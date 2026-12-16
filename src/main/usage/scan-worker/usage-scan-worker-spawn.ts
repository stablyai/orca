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
  scanOpenCodeUsageOnWorker,
  UsageScanWorkerClient
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

let sharedClient: UsageScanWorkerClient | null = null

async function getSharedClient(): Promise<UsageScanWorkerClient> {
  if (!sharedClient) {
    const workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      USAGE_SCAN_WORKER_ENTRY_FILENAME
    )
    await access(workerPath)
    sharedClient ??= new UsageScanWorkerClient({
      workerFactory: () => spawnWorkerThread(workerPath, { name: 'orca-usage-scan' })
    })
  }
  return sharedClient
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

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export async function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return (await getSharedClient()).splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  const client = sharedClient
  sharedClient = null
  await client?.dispose()
}

export async function getGeminiUsageViaWorker(userDataPath: string) {
  return (await getSharedClient()).geminiUsage(userDataPath)
}
