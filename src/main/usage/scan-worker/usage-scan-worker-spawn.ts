import { access } from 'node:fs/promises'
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
  scanClaudeUsageOnWorker,
  scanCodexUsageOnWorker,
  scanMuseUsageOnWorker,
  scanAntigravityUsageOnWorker,
  type AntigravityUsageScanRequest,
  scanOpenCodeUsageOnWorker,
  UsageScanWorkerClient,
  UsageScanWorkerUnavailableError
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

type SharedClient = Pick<UsageScanWorkerClient, 'scan' | 'splitCacheFile' | 'dispose'>
let sharedClient: SharedClient | null = null

function getSharedClient(): SharedClient {
  if (sharedClient) {
    return sharedClient
  }
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  const client = new UsageScanWorkerClient({
    workerFactory: () => spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
  })
  // Check the entry without blocking the host or queuing a request on a missing worker.
  const ready = access(workerPath).catch(() => {
    if (sharedClient === shared) {
      sharedClient = null
    }
    throw new UsageScanWorkerUnavailableError(`Usage scan worker entry not found: ${workerPath}`)
  })
  const shared: SharedClient = {
    scan: async (body) => {
      await ready
      return client.scan(body)
    },
    splitCacheFile: async (request) => {
      await ready
      return client.splitCacheFile(request)
    },
    dispose: () => client.dispose()
  }
  sharedClient = shared
  return shared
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

export function scanAntigravityUsageViaWorker(request: AntigravityUsageScanRequest) {
  return scanAntigravityUsageOnWorker((body) => getSharedClient().scan(body), request)
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return getSharedClient().splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const client = sharedClient
  sharedClient = null
  await client?.dispose()
}
