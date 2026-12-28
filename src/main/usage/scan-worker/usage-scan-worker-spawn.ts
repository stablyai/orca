import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { settleAllOrThrowFirst } from '#shared/concurrency/map-with-concurrency'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { ClaudeUsageDailyAggregate, ClaudeUsageSession } from '../../claude-usage/types'
import type { CodexUsageDailyAggregate, CodexUsageSession } from '../../codex-usage/types'
import type { OpenCodeUsageDailyAggregate, OpenCodeUsageSession } from '../../opencode-usage/types'
import type { MuseUsageDailyAggregate, MuseUsageSession } from '../../muse-usage/types'
import type { KiroUsageDay, KiroUsageSession } from '../kiro/types'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import type {
  UsageCacheSplitRequest,
  UsageCacheSplitResult,
  UsageSourceCacheRef
} from '../cache/usage-source-cache-file'
import {
  scanClaudeUsageOnWorker,
  scanCodexUsageOnWorker,
  scanMuseUsageOnWorker,
  scanKiroUsageOnWorker,
  scanOpenCodeUsageOnWorker,
  UsageScanWorkerClient
} from './usage-scan-worker-client'

// Keep built-entry layout and the worker singletons outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

function defaultWorkerFactory(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  // The scheduler rejects the scan on a synchronous spawn failure, worker error or exit.
  return spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
}

let sharedClient: UsageScanWorkerClient | null = null
// Why: a stalled scan kills its whole worker, so Kiro gets its own to spare the other providers.
let kiroClient: UsageScanWorkerClient | null = null

function getSharedClient(): UsageScanWorkerClient {
  sharedClient ??= new UsageScanWorkerClient({ workerFactory: defaultWorkerFactory })
  return sharedClient
}

function getKiroClient(): UsageScanWorkerClient {
  kiroClient ??= new UsageScanWorkerClient({ workerFactory: defaultWorkerFactory })
  return kiroClient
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

export function scanKiroUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef
): Promise<{
  sessions: KiroUsageSession[]
  dailyAggregates: KiroUsageDay[]
}> {
  return scanKiroUsageOnWorker((body) => getKiroClient().scan(body), worktrees, sourceCache)
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return getSharedClient().splitCacheFile(request)
}

/** Kiro's split must queue on the same worker as its scans. */
export function splitKiroUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return getKiroClient().splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const clients = [sharedClient, kiroClient].filter((client) => client !== null)
  await settleAllOrThrowFirst(
    clients.map(async (client) => {
      // Keep failed retirements reachable so the post-drain pass can verify a late exit.
      await client.dispose()
      if (client === sharedClient) {
        sharedClient = null
      }
      if (client === kiroClient) {
        kiroClient = null
      }
    })
  )
}
