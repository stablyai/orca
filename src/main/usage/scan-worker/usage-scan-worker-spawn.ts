import { access } from 'node:fs/promises'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { ClaudeUsageDailyAggregate, ClaudeUsageSession } from '../../claude-usage/types'
import type { CodexUsageDailyAggregate, CodexUsageSession } from '../../codex-usage/types'
import type { OpenCodeUsageDailyAggregate, OpenCodeUsageSession } from '../../opencode-usage/types'
import type { MuseUsageDailyAggregate, MuseUsageSession } from '../../muse-usage/types'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import type {
  UsageCacheSplitRequest,
  UsageCacheSplitResult,
  UsageSourceCacheRef
} from '../cache/usage-source-cache-file'
import {
  scanAntigravityUsageOnWorker,
  scanClaudeUsageOnWorker,
  scanCodexUsageOnWorker,
  scanMuseUsageOnWorker,
  scanOpenCodeUsageOnWorker,
  UsageScanWorkerClient,
  UsageScanWorkerUnavailableError
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

async function openUsageScanWorker(): Promise<UsageScanWorkerClient> {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  await access(workerPath).catch(() => {
    throw new UsageScanWorkerUnavailableError(`Usage scan worker entry not found: ${workerPath}`)
  })
  return new UsageScanWorkerClient({
    workerFactory: () => spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
  })
}

let sharedClient: Promise<UsageScanWorkerClient> | null = null
// A stalled scan retires its whole worker, so Antigravity runs apart from the other providers.
let antigravityClient: Promise<UsageScanWorkerClient> | null = null

function getSharedClient(): Promise<UsageScanWorkerClient> {
  if (!sharedClient) {
    const opening = openUsageScanWorker().catch((error: unknown) => {
      if (sharedClient === opening) {
        sharedClient = null
      }
      throw error
    })
    sharedClient = opening
  }
  return sharedClient
}

function getAntigravityClient(): Promise<UsageScanWorkerClient> {
  if (!antigravityClient) {
    const opening = openUsageScanWorker().catch((error: unknown) => {
      if (antigravityClient === opening) {
        antigravityClient = null
      }
      throw error
    })
    antigravityClient = opening
  }
  return antigravityClient
}

export function scanClaudeUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef,
  profileDirs: string[]
): Promise<{
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
}> {
  return scanClaudeUsageOnWorker(
    async (body) =>
      (await getSharedClient()).scan(
        body.providerId === 'claude' ? { ...body, profileDirs } : body
      ),
    worktrees,
    sourceCache
  )
}

export async function readClaudeChatTurnUsageViaWorker(
  turn: AutomationClaudeChatTurn,
  profileDirs: string[]
): Promise<ClaudeUsageSession | null> {
  return (await getSharedClient()).readClaudeChatTurn({
    operation: 'claudeChatTurn',
    providerId: 'claude',
    turn,
    profileDirs
  })
}

export function scanCodexUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef
): Promise<{
  sessions: CodexUsageSession[]
  dailyAggregates: CodexUsageDailyAggregate[]
}> {
  return scanCodexUsageOnWorker(
    async (body) => (await getSharedClient()).scan(body),
    worktrees,
    sourceCache
  )
}

export function scanOpenCodeUsageDatabasesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef,
  accountDataDirs: string[]
): Promise<{
  sessions: OpenCodeUsageSession[]
  dailyAggregates: OpenCodeUsageDailyAggregate[]
}> {
  return scanOpenCodeUsageOnWorker(
    async (body) =>
      (await getSharedClient()).scan(
        body.providerId === 'opencode' ? { ...body, accountDataDirs } : body
      ),
    worktrees,
    sourceCache
  )
}

export function scanMuseUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef
): Promise<{
  sessions: MuseUsageSession[]
  dailyAggregates: MuseUsageDailyAggregate[]
}> {
  return scanMuseUsageOnWorker(
    async (body) => (await getSharedClient()).scan(body),
    worktrees,
    sourceCache
  )
}

export function scanAntigravityUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef,
  roots: Parameters<typeof scanAntigravityUsageOnWorker>[3]
): ReturnType<typeof scanAntigravityUsageOnWorker> {
  return scanAntigravityUsageOnWorker(
    async (body) => (await getAntigravityClient()).scan(body),
    worktrees,
    sourceCache,
    roots
  )
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export async function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return (await getSharedClient()).splitCacheFile(request)
}

export async function splitAntigravityUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return (await getAntigravityClient()).splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const openings = [sharedClient, antigravityClient]
  sharedClient = null
  antigravityClient = null
  await Promise.all(
    openings.map(async (opening) => {
      const client = await opening?.catch(() => null)
      await client?.dispose()
    })
  )
}
