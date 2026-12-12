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

let shared: { client: UsageScanWorkerClient; ready: Promise<UsageScanWorkerClient> } | null = null

function getSharedClient(): Promise<UsageScanWorkerClient> {
  if (shared) {
    return shared.ready
  }
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
  const client = new UsageScanWorkerClient({
    workerFactory: () => spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
  })
  const ready = access(workerPath).then(
    () => client,
    () => {
      if (shared?.client === client) {
        shared = null
      }
      const error = new UsageScanWorkerUnavailableError(
        `Usage scan worker entry not found: ${workerPath}`
      )
      console.warn(
        `[usage-scan] worker unavailable; usage scans will report an error. ${error.message}`
      )
      throw error
    }
  )
  shared = { client, ready }
  return ready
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
) {
  return scanMuseUsageOnWorker(
    async (body) => (await getSharedClient()).scan(body),
    worktrees,
    sourceCache
  )
}

export function scanAntigravityUsageViaWorker(request: AntigravityUsageScanRequest) {
  return scanAntigravityUsageOnWorker(async (body) => (await getSharedClient()).scan(body), request)
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export async function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return (await getSharedClient()).splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const client = shared?.client
  shared = null
  await client?.dispose()
}
