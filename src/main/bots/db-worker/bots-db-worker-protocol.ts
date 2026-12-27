// Electron-free: shared by the bots DB worker and its client. Requests are namespaced by store, so
// another bot store joins by adding its name and op table.

import type { BotItemCommitted, ItemReminderScope } from '#shared/bots/items/bot-item-committed'

export const BOTS_DB_STORES = ['items', 'work', 'reminders'] as const

export type BotsDbStoreName = (typeof BOTS_DB_STORES)[number]

export type BotsDbWorkerRequest = {
  id: number
  store: BotsDbStoreName
  /** The store's file: one per profile. */
  path: string
  op: string
  args: unknown[]
  reminderScope?: ItemReminderScope
  /** Live host toggle for Slack item-question intents on items calls. */
  slackIntentsEnabled?: boolean
}

export type BotsDbWorkerResponse =
  | { id: number; ok: true; value: unknown; committed?: BotItemCommitted[] }
  /** `code` and `data` carry a store's own refusal (an item error) to the caller. */
  | { id: number; ok: false; error: string; code?: string; data?: unknown }
