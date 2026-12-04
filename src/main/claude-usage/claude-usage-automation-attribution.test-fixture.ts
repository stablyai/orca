import type { ClaudeUsagePersistedState } from './types'

export const BOT_CLAUDE_SESSION_ID = 'b20f9a42-1d0d-4d2c-8f4a-6e4b8f9a1c31'
export const BOT_FOLDER_WORKSPACE_ID = 'folder:5f0c1c54-0d02-4c54-9c1b-2f6c7a8d9e01'
export const BOT_RUN_STARTED_AT = Date.parse('2026-12-03T11:03:07.300Z')
/** When the bot chat's first Claude turn was sent. */
export const BOT_SESSION_FIRST_TURN_AT = Date.parse('2026-12-03T11:03:12.900Z')
/** Just before the index scan below, so the scan already covers the run. */
export const BOT_RUN_COMPLETED_AT = Date.parse('2026-12-03T11:05:51.421Z')

/** A bot run's Claude index entry: the bot folder is keyed by `repoId::path`, never by `folder:<id>`. */
export function botRunClaudeUsageState(): ClaudeUsagePersistedState {
  return {
    schemaVersion: 7,
    worktreeFingerprint: '[]',
    processedFiles: [],
    sessions: [
      {
        sessionId: BOT_CLAUDE_SESSION_ID,
        firstTimestamp: new Date(BOT_SESSION_FIRST_TURN_AT).toISOString(),
        lastTimestamp: '2026-12-03T11:05:40.000Z',
        model: 'claude-sonnet-4-6',
        lastCwd: '/home/me/.orca/bots/scout',
        lastGitBranch: null,
        primaryWorktreeId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
        primaryRepoId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b',
        turnCount: 2,
        totalInputTokens: 1200,
        totalOutputTokens: 300,
        totalCacheReadTokens: 0,
        totalCacheWriteTokens: 0,
        totalCacheWrite1hTokens: 0,
        locationBreakdown: [
          {
            locationKey: 'worktree:8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
            projectLabel: '.orca/bots/scout',
            repoId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b',
            worktreeId: '8dc3b4b9-5f1e-4c4e-9a5c-1c1d2e3f4a5b::/home/me/.orca/bots/scout',
            turnCount: 2,
            inputTokens: 1200,
            outputTokens: 300,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cacheWrite1hTokens: 0
          }
        ]
      }
    ],
    dailyAggregates: [],
    scanState: {
      enabled: true,
      lastScanStartedAt: Date.parse('2026-12-03T11:05:51.423Z'),
      lastScanCompletedAt: Date.parse('2026-12-03T11:05:51.423Z'),
      lastScanError: null
    }
  }
}

export function claudeUsageStateAccess(state: ClaudeUsagePersistedState) {
  return {
    getState: () => state,
    refresh: async () => ({ lastScanError: null }),
    isScanning: () => false
  }
}
