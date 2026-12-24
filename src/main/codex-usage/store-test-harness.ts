import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { createTestUsageStoreHost } from '../usage/usage-store-host-test-fixture'
import { scanCodexUsageFilesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import { CodexUsageStore } from './store'
import type { CodexUsagePersistedState } from './types'

export function createEmptyScanResult() {
  return {
    sessions: [],
    dailyAggregates: []
  }
}

export function createWorktreeUsageSession(worktreeId: string) {
  const tokens = {
    eventCount: 1,
    inputTokens: 1000,
    cachedInputTokens: 400,
    cacheWriteTokens: 0,
    outputTokens: 250,
    reasoningOutputTokens: 100,
    totalTokens: 1250,
    hasInferredPricing: false,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextCacheWriteTokens: 0,
    longContextOutputTokens: 0
  }
  return {
    sessionId: 'session-1',
    firstTimestamp: '2026-04-10T15:00:00.000Z',
    lastTimestamp: '2026-04-10T15:05:00.000Z',
    primaryModel: 'gpt-5',
    hasMixedModels: false,
    primaryProjectLabel: 'Repo',
    hasMixedLocations: false,
    primaryWorktreeId: worktreeId,
    primaryRepoId: 'repo-1',
    totalInputTokens: 1000,
    totalCachedInputTokens: 400,
    totalOutputTokens: 250,
    totalReasoningOutputTokens: 100,
    ...tokens,
    locationBreakdown: [
      {
        locationKey: `worktree:${worktreeId}`,
        projectLabel: 'Repo',
        repoId: 'repo-1',
        worktreeId,
        ...tokens
      }
    ],
    modelBreakdown: [{ modelKey: 'gpt-5', modelLabel: 'gpt-5', ...tokens }],
    locationModelBreakdown: [
      {
        locationKey: `worktree:${worktreeId}`,
        modelKey: 'gpt-5',
        modelLabel: 'gpt-5',
        repoId: 'repo-1',
        worktreeId,
        ...tokens
      }
    ]
  }
}

export function createStoreWithState(state: Partial<CodexUsagePersistedState>): CodexUsageStore {
  writeFileSync(
    join(activeUserData, 'orca-codex-usage.json'),
    JSON.stringify({
      schemaVersion: 8,
      worktreeFingerprint: null,
      processedFiles: [],
      sessions: [],
      dailyAggregates: [],
      scanState: {
        enabled: false,
        lastScanStartedAt: null,
        lastScanCompletedAt: null,
        lastScanError: null
      },
      ...state
    })
  )
  return new CodexUsageStore(createTestUsageStoreHost({ userDataPath: activeUserData }))
}

let activeUserData: string
export function setupCodexUsageStoreEnv(): { tempUserData: string } {
  const env = { tempUserData: '' }

  beforeEach(() => {
    env.tempUserData = mkdtempSync(join(tmpdir(), 'orca-codex-usage-store-'))
    activeUserData = env.tempUserData
    vi.mocked(scanCodexUsageFilesViaWorker).mockReset()
    vi.mocked(scanCodexUsageFilesViaWorker).mockResolvedValue(createEmptyScanResult())
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T12:00:00.000-04:00'))
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(env.tempUserData, { recursive: true, force: true })
  })

  return env
}
