#!/usr/bin/env node

/**
 * One-time auth script to generate a Telegram session string.
 * Run: npm run auth
 *
 * Prerequisites:
 * 1. Go to https://my.telegram.org/apps and create an app
 * 2. Set TELEGRAM_API_ID and TELEGRAM_API_HASH env vars
 */

import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, output: process.stderr });

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, (answer) => resolve(answer.trim()));
  });
}

async function main() {
  const apiId = parseInt(process.env.TELEGRAM_API_ID || "", 10);
  const apiHash = process.env.TELEGRAM_API_HASH || "";

  if (!apiId || !apiHash) {
    console.error("Missing TELEGRAM_API_ID or TELEGRAM_API_HASH environment variables.");
    console.error("");
    console.error("Steps:");
    console.error("  1. Go to https://my.telegram.org/apps");
    console.error("  2. Create an application");
    console.error("  3. Run:");
    console.error("     TELEGRAM_API_ID=12345 TELEGRAM_API_HASH=abc123 npm run auth");
    process.exit(1);
  }

  const session = new StringSession("");
  const client = new TelegramClient(session, apiId, apiHash, {
    connectionRetries: 5,
  });

  console.error("Starting Telegram authentication...");
  console.error("");

  await client.start({
    phoneNumber: () => ask("Enter your phone number (with country code, e.g. +1234567890): "),
    password: () => ask("Enter your 2FA password (if enabled, otherwise press Enter): "),
    phoneCode: () => ask("Enter the code Telegram sent you: "),
    onError: (err) => console.error("Auth error:", err.message),
  });

  const sessionString = client.session.save() as unknown as string;

  console.error("");
  console.error("Authentication successful!");
  console.error("");
  console.error("Your session string (save this, you'll need it):");
  console.error("─".repeat(60));
  // Print session to stdout so it can be captured with redirection
  console.log(sessionString);
  console.error("─".repeat(60));
  console.error("");
  console.error("Set these environment variables for the MCP server:");
  console.error(`  TELEGRAM_API_ID=${apiId}`);
  console.error(`  TELEGRAM_API_HASH=${apiHash}`);
  console.error(`  TELEGRAM_SESSION=${sessionString.substring(0, 20)}...`);

  await client.disconnect();
  rl.close();
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
