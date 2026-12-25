import { expect, it } from 'vitest'
import { resolveCodexAutomationRunUsage } from './codex-automation-run-attribution'
import type { CodexUsagePersistedState, CodexUsageSession } from './types'

const THREAD_ID = '019a8f2e-3b6c-7d10-9e4f-5a6b7c8d9e0f'
const FIRST_TURN_AT = Date.parse('2026-12-03T11:03:12.900Z')
const RUN_STARTED_AT = Date.parse('2026-12-03T11:05:07.300Z')
const RUN_COMPLETED_AT = Date.parse('2026-12-03T11:05:51.421Z')

function threadSession(firstAt: number, lastAt: number): CodexUsageSession {
  return {
    sessionId: THREAD_ID,
    firstTimestamp: new Date(firstAt).toISOString(),
    lastTimestamp: new Date(lastAt).toISOString(),
    primaryModel: 'gpt-5.2',
    hasMixedModels: false,
    primaryProjectLabel: '.orca/bots/scout',
    hasMixedLocations: false,
    primaryWorktreeId: null,
    primaryRepoId: null,
    eventCount: 2,
    totalInputTokens: 1200,
    totalCachedInputTokens: 0,
    totalOutputTokens: 300,
    totalReasoningOutputTokens: 0,
    totalTokens: 1500,
    hasInferredPricing: false,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextOutputTokens: 0,
    locationBreakdown: [],
    modelBreakdown: [],
    locationModelBreakdown: []
  }
}

function codexState(
  sessions: CodexUsageSession[],
  scanFinishedAt: number | null
): CodexUsagePersistedState {
  return {
    schemaVersion: 7,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions,
    dailyAggregates: [],
    scanState: {
      enabled: true,
      lastScanStartedAt: scanFinishedAt,
      lastScanCompletedAt: scanFinishedAt,
      lastScanError: null
    }
  }
}

it('concludes a stale-chat run without a forced rescan', async () => {
  let forced = 0
  const state = codexState(
    [threadSession(FIRST_TURN_AT, RUN_COMPLETED_AT - 10_000)],
    RUN_STARTED_AT - 60_000
  )
  const usage = await resolveCodexAutomationRunUsage(
    {
      worktreeId: 'repo-1::/home/me/.orca/bots/scout',
      terminalSessionId: null,
      providerSessionId: THREAD_ID,
      startedAt: RUN_STARTED_AT,
      completedAt: RUN_COMPLETED_AT
    },
    {
      getState: () => state,
      refresh: async (force) => {
        if (force) {
          forced += 1
        }
        return { lastScanError: null }
      },
      isScanning: () => false
    }
  )

  expect(usage.status).toBe('unavailable')
  expect(usage.unavailableReason).toBe('no_matching_session')
  expect(forced).toBe(0)
})
