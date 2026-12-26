import { existsSync } from 'node:fs'
import type { Worker } from 'node:worker_threads'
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
  UsageScanWorkerClient
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

function defaultWorkerFactory(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  // Reject missing entries synchronously; never await a worker that cannot become ready.
  if (!existsSync(workerPath)) {
    throw new Error(`Usage scan worker entry not found: ${workerPath}`)
  }
  return spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
}

let sharedClient: UsageScanWorkerClient | null = null
// A stalled scan retires its whole worker, so Antigravity runs apart from the other providers.
let antigravityClient: UsageScanWorkerClient | null = null

function getSharedClient(): UsageScanWorkerClient {
  sharedClient ??= new UsageScanWorkerClient({ workerFactory: defaultWorkerFactory })
  return sharedClient
}

function getAntigravityClient(): UsageScanWorkerClient {
  antigravityClient ??= new UsageScanWorkerClient({ workerFactory: defaultWorkerFactory })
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
    (body) =>
      getSharedClient().scan(body.providerId === 'claude' ? { ...body, profileDirs } : body),
    worktrees,
    sourceCache
  )
}

export function scanCodexUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef
): Promise<{
  sessions: CodexUsageSession[]
  dailyAggregates: CodexUsageDailyAggregate[]
}> {
  return scanCodexUsageOnWorker((body) => getSharedClient().scan(body), worktrees, sourceCache)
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
    (body) =>
      getSharedClient().scan(body.providerId === 'opencode' ? { ...body, accountDataDirs } : body),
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
  return scanMuseUsageOnWorker((body) => getSharedClient().scan(body), worktrees, sourceCache)
}

export function scanAntigravityUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef,
  roots: Parameters<typeof scanAntigravityUsageOnWorker>[3]
): ReturnType<typeof scanAntigravityUsageOnWorker> {
  return scanAntigravityUsageOnWorker(
    (body) => getAntigravityClient().scan(body),
    worktrees,
    sourceCache,
    roots
  )
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return getSharedClient().splitCacheFile(request)
}

export function splitAntigravityUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return getAntigravityClient().splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const clients = [sharedClient, antigravityClient]
  sharedClient = null
  antigravityClient = null
  await Promise.all(clients.map(async (client) => client?.dispose()))
}
