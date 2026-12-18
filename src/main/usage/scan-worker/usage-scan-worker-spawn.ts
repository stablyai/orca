import { access } from 'node:fs/promises'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { ClaudeUsageDailyAggregate, ClaudeUsageSession } from '../../claude-usage/types'
import type { CodexUsageDailyAggregate, CodexUsageSession } from '../../codex-usage/types'
import type { OpenCodeUsageDailyAggregate, OpenCodeUsageSession } from '../../opencode-usage/types'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import type { UsageScanWorkerScanBody } from './usage-scan-worker-protocol'
import type {
  UsageCacheSplitRequest,
  UsageCacheSplitResult,
  UsageSourceCacheRef
} from '../cache/usage-source-cache-file'
import {
  scanClaudeUsageOnWorker,
  scanCodexUsageOnWorker,
  scanOpenCodeUsageOnWorker,
  scanTokenUsageOnWorker,
  UsageScanWorkerClient,
  UsageScanWorkerUnavailableError
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

async function createSharedClient(): Promise<UsageScanWorkerClient> {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  try {
    await access(workerPath)
  } catch {
    throw new UsageScanWorkerUnavailableError(`Usage scan worker entry not found: ${workerPath}`)
  }
  return new UsageScanWorkerClient({
    workerFactory: () => spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
  })
}

let sharedClient: Promise<UsageScanWorkerClient> | null = null

async function getSharedClient(): Promise<UsageScanWorkerClient> {
  sharedClient ??= createSharedClient()
  const pending = sharedClient
  try {
    return await pending
  } catch (error) {
    if (sharedClient === pending) {
      sharedClient = null
    }
    throw error
  }
}

async function scanUsage(body: UsageScanWorkerScanBody) {
  const client = await getSharedClient()
  return client.scan(body)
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
    (body) => scanUsage(body.providerId === 'claude' ? { ...body, profileDirs } : body),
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
  return scanCodexUsageOnWorker(scanUsage, worktrees, sourceCache)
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
    (body) => scanUsage(body.providerId === 'opencode' ? { ...body, accountDataDirs } : body),
    worktrees,
    sourceCache
  )
}

export function scanTokenUsageFilesViaWorker(
  providerId: 'muse' | 'lumo',
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef
) {
  return scanTokenUsageOnWorker(scanUsage, providerId, worktrees, sourceCache)
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export async function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  const client = await getSharedClient()
  return client.splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const pending = sharedClient
  sharedClient = null
  const client = await pending?.catch(() => null)
  await client?.dispose()
}
