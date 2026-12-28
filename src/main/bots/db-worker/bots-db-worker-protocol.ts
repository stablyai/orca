// Electron-free: shared by the bots DB worker and its client. Requests are namespaced by store, so
// another bot store joins by adding its name and op table.
import type { PendingWaitingAsk } from '../items/bot-item-waiting-ask-keep'

export const BOTS_DB_STORES = ['items', 'work'] as const

export type BotsDbStoreName = (typeof BOTS_DB_STORES)[number]

/** Internal writer-only op for fire-and-forget waiting-ask cache repairs handed off by the WAL reader. */
export const BOTS_DB_KEEP_WAITING_ASKS_OP = '__keepWaitingAsks'

export type BotsDbWorkerRequest = {
  id: number
  store: BotsDbStoreName
  /** The store's file: one per profile. */
  path: string
  inodeKey?: string
  op: string
  args: unknown[]
  /** Live host toggle for Slack item-question intents on items calls. */
  slackIntentsEnabled?: boolean
}

export type BotsDbWorkerResponse =
  | {
      id: number
      ok: true
      value: unknown
      inodeKey?: string
      pendingWaitingAsks?: readonly PendingWaitingAsk[]
    }
  | { id: number; ok: false; fallbackToWriter: true }
  /** `code` and `data` carry a store's own refusal (an item error) to the caller. */
  | {
      id: number
      ok: false
      fallbackToWriter?: false
      error: string
      code?: string
      data?: unknown
    }
