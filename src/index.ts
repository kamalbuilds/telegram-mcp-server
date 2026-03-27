#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions/index.js";

// --- Telegram Client Setup ---

const API_ID = parseInt(process.env.TELEGRAM_API_ID || "", 10);
const API_HASH = process.env.TELEGRAM_API_HASH || "";
const SESSION_STRING = process.env.TELEGRAM_SESSION || "";

if (!API_ID || !API_HASH || !SESSION_STRING) {
  console.error("Missing required env vars: TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_SESSION");
  console.error("Run 'npm run auth' first to generate a session string.");
  process.exit(1);
}

const session = new StringSession(SESSION_STRING);
const client = new TelegramClient(session, API_ID, API_HASH, {
  connectionRetries: 5,
});

let connected = false;

async function ensureConnected(): Promise<void> {
  if (!connected) {
    await client.connect();
    connected = true;
    console.error("[telegram-mcp] Connected to Telegram");
  }
}

// --- Helper: resolve a chat identifier to an entity ---

async function resolveEntity(chatId: string): Promise<Api.TypeInputPeer> {
  await ensureConnected();
  const numericId = parseInt(chatId, 10);
  if (!isNaN(numericId)) {
    return await client.getInputEntity(numericId);
  }
  const username = chatId.startsWith("@") ? chatId : `@${chatId}`;
  return await client.getInputEntity(username);
}

// --- Helper: format a message for output ---

function formatMessage(msg: Api.Message): Record<string, unknown> {
  return {
    id: msg.id,
    date: msg.date ? new Date(msg.date * 1000).toISOString() : null,
    from: msg.fromId
      ? "userId" in msg.fromId
        ? (msg.fromId as Api.PeerUser).userId.toString()
        : "channelId" in msg.fromId
          ? (msg.fromId as Api.PeerChannel).channelId.toString()
          : null
      : null,
    text: msg.message || "",
    views: msg.views ?? null,
    forwards: msg.forwards ?? null,
    replyTo: msg.replyTo?.replyToMsgId ?? null,
    media: msg.media ? msg.media.className : null,
  };
}

// --- MCP Server ---

const server = new McpServer({
  name: "telegram-mcp",
  version: "1.0.0",
});

// Tool 1: List dialogs (chats, channels, groups)
server.tool(
  "list_chats",
  "List your Telegram chats, channels, and groups. Returns chat name, ID, type, and unread count.",
  {
    limit: z.number().optional().default(30).describe("Max number of chats to return (default 30)"),
    filter: z.enum(["all", "channels", "groups", "users"]).optional().default("all").describe("Filter by chat type"),
  },
  async (input) => {
    await ensureConnected();

    const dialogs = await client.getDialogs({ limit: input.limit });

    const results = dialogs
      .filter((d) => {
        if (input.filter === "all") return true;
        if (input.filter === "channels") return d.isChannel && !d.isGroup;
        if (input.filter === "groups") return d.isGroup;
        if (input.filter === "users") return d.isUser;
        return true;
      })
      .map((d) => ({
        id: d.id?.toString(),
        name: d.title || d.name || "Unknown",
        type: d.isChannel ? "channel" : d.isGroup ? "group" : d.isUser ? "user" : "other",
        unreadCount: d.unreadCount,
        username: (d.entity as any)?.username || null,
      }));

    return {
      content: [{ type: "text" as const, text: JSON.stringify(results, null, 2) }],
    };
  }
);

// Tool 2: Read messages from a chat/channel/group
server.tool(
  "read_messages",
  "Read messages from a Telegram chat, channel, or group. Use a chat ID (from list_chats) or @username.",
  {
    chat: z.string().describe("Chat ID (numeric) or @username of the channel/group"),
    limit: z.number().optional().default(20).describe("Number of messages to fetch (default 20, max 100)"),
    offset_id: z.number().optional().describe("Fetch messages before this message ID (for pagination)"),
    search: z.string().optional().describe("Search query to filter messages"),
  },
  async (input) => {
    const entity = await resolveEntity(input.chat);
    const limit = Math.min(input.limit, 100);

    const messages = await client.getMessages(entity, {
      limit,
      offsetId: input.offset_id,
      search: input.search,
    });

    const formatted = messages
      .filter((m): m is Api.Message => m instanceof Api.Message)
      .map(formatMessage);

    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({ chat: input.chat, count: formatted.length, messages: formatted }, null, 2),
      }],
    };
  }
);

// Tool 3: Search messages across all chats or in a specific chat
server.tool(
  "search_messages",
  "Search for messages across all Telegram chats or within a specific chat.",
  {
    query: z.string().describe("Search query"),
    chat: z.string().optional().describe("Optional: limit search to this chat ID or @username"),
    limit: z.number().optional().default(20).describe("Max results (default 20)"),
  },
  async (input) => {
    await ensureConnected();

    let peer: Api.TypeInputPeer | undefined;
    if (input.chat) {
      peer = await resolveEntity(input.chat);
    }

    let formatted: Record<string, unknown>[];

    if (peer) {
      const messages = await client.getMessages(peer, {
        search: input.query,
        limit: Math.min(input.limit, 100),
      });
      formatted = messages
        .filter((m): m is Api.Message => m instanceof Api.Message)
        .map(formatMessage);
    } else {
      const result = await client.invoke(
        new Api.messages.SearchGlobal({
          q: input.query,
          filter: new Api.InputMessagesFilterEmpty(),
          minDate: 0,
          maxDate: 0,
          offsetRate: 0,
          offsetPeer: new Api.InputPeerEmpty(),
          offsetId: 0,
          limit: Math.min(input.limit, 100),
        })
      );

      const msgs = "messages" in result ? result.messages : [];
      formatted = (msgs as Api.TypeMessage[])
        .filter((m): m is Api.Message => m instanceof Api.Message)
        .map(formatMessage);
    }

    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({ query: input.query, count: formatted.length, messages: formatted }, null, 2),
      }],
    };
  }
);

// Tool 4: Get chat/channel info
server.tool(
  "get_chat_info",
  "Get detailed information about a Telegram chat, channel, or group.",
  {
    chat: z.string().describe("Chat ID (numeric) or @username"),
  },
  async (input) => {
    await ensureConnected();
    const entityId = input.chat.startsWith("@") ? input.chat : (parseInt(input.chat, 10) || input.chat);
    const entity = await client.getEntity(entityId);

    const info: Record<string, unknown> = {
      id: "id" in entity ? entity.id?.toString() : null,
      type: entity.className,
    };

    if (entity instanceof Api.Channel) {
      info.title = entity.title;
      info.username = entity.username || null;
      info.participantsCount = entity.participantsCount ?? null;
      info.about = null;
      info.megagroup = entity.megagroup;

      try {
        const full = await client.invoke(
          new Api.channels.GetFullChannel({ channel: await client.getInputEntity(entity) })
        );
        if (full.fullChat instanceof Api.ChannelFull) {
          info.about = full.fullChat.about || null;
          info.participantsCount = full.fullChat.participantsCount ?? info.participantsCount;
          info.onlineCount = full.fullChat.onlineCount ?? null;
        }
      } catch {
        // Some channels restrict full info
      }
    } else if (entity instanceof Api.User) {
      info.firstName = entity.firstName;
      info.lastName = entity.lastName;
      info.username = entity.username || null;
      info.phone = entity.phone || null;
      info.bot = entity.bot;
    } else if (entity instanceof Api.Chat) {
      info.title = entity.title;
      info.participantsCount = entity.participantsCount ?? null;
    }

    return {
      content: [{ type: "text" as const, text: JSON.stringify(info, null, 2) }],
    };
  }
);

// Tool 5: Send a message
server.tool(
  "send_message",
  "Send a message to a Telegram chat, channel, or group.",
  {
    chat: z.string().describe("Chat ID (numeric) or @username"),
    text: z.string().describe("Message text to send"),
    reply_to: z.number().optional().describe("Optional: message ID to reply to"),
  },
  async (input) => {
    const entity = await resolveEntity(input.chat);

    const result = await client.sendMessage(entity, {
      message: input.text,
      replyTo: input.reply_to,
    });

    return {
      content: [{
        type: "text" as const,
        text: JSON.stringify({ sent: true, messageId: result.id, chat: input.chat }),
      }],
    };
  }
);

// --- Start ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[telegram-mcp] MCP server running on stdio");
}

main().catch((err) => {
  console.error("[telegram-mcp] Fatal:", err);
  process.exit(1);
});
