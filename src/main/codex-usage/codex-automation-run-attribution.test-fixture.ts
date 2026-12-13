import {
  BOT_RUN_COMPLETED_AT,
  BOT_RUN_STARTED_AT
} from '../claude-usage/claude-usage-automation-attribution.test-fixture'
import { CODEX_USAGE_SCHEMA_VERSION } from './codex-usage-provider'
import { createWorktreeUsageSession } from './store-test-harness'
import type { CodexUsagePersistedState } from './types'

export const BOT_CODEX_THREAD_ID = '019a8f2e-3b6c-7d10-9e4f-5a6b7c8d9e0f'
/** Codex keys the bot folder by `repoId::path`, never by `folder:<id>`. */
const BOT_FOLDER_USAGE_WORKTREE_ID = 'repo-1::/home/me/.orca/bots/scout'
const BOT_CODEX_LAST_TURN_AT = Date.parse('2026-12-03T11:05:40.000Z')
export const BOT_CODEX_FIRST_TURN_AT = BOT_RUN_STARTED_AT + 5_000

type CodexThreadSpan = { sessionId: string; firstAt: number; lastAt: number }

/** The bot chat's thread (from `botThreadFirstAt`) plus any other threads in the same bot folder. */
export function botRunCodexUsageState(
  botThreadFirstAt = BOT_CODEX_FIRST_TURN_AT,
  otherThreads: CodexThreadSpan[] = []
): CodexUsagePersistedState {
  return {
    schemaVersion: CODEX_USAGE_SCHEMA_VERSION,
    worktreeFingerprint: null,
    processedFiles: [],
    dailyAggregates: [],
    sessions: [
      { sessionId: BOT_CODEX_THREAD_ID, firstAt: botThreadFirstAt, lastAt: BOT_CODEX_LAST_TURN_AT },
      ...otherThreads
    ].map(({ sessionId, firstAt, lastAt }) => ({
      ...createWorktreeUsageSession(BOT_FOLDER_USAGE_WORKTREE_ID),
      sessionId,
      firstTimestamp: new Date(firstAt).toISOString(),
      lastTimestamp: new Date(lastAt).toISOString()
    })),
    scanState: {
      enabled: true,
      lastScanStartedAt: BOT_RUN_COMPLETED_AT,
      lastScanCompletedAt: BOT_RUN_COMPLETED_AT,
      lastScanError: null
    }
  }
}

export function codexUsageStateAccess(state: CodexUsagePersistedState) {
  return {
    getState: () => state,
    refresh: async () => ({ lastScanError: null }),
    isScanning: () => false
  }
}
