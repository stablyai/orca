import type {
  MistralVibeUsageDailyAggregate,
  MistralVibeUsageSession,
  VibeLedgerBatch
} from '../../mistral-vibe-analytics/types'
import { access } from 'node:fs/promises'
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
  scanClaudeUsageOnWorker,
  scanCodexUsageOnWorker,
  scanMuseUsageOnWorker,
  scanOpenCodeUsageOnWorker,
  UsageScanWorkerClient
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

function workerEntryPath(): string {
  return resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    USAGE_SCAN_WORKER_ENTRY_FILENAME
  )
}

function defaultWorkerFactory(): Worker {
  return spawnWorkerThread(workerEntryPath(), {
    name: 'orca-usage-scan',
    workerData: { vibeHistoryOwner: true }
  })
}

let sharedClient: UsageScanWorkerClient | null = null
let generation = 0

async function getSharedClient(): Promise<UsageScanWorkerClient> {
  if (!sharedClient) {
    const requestedGeneration = generation
    // Reject missing builds before queuing work, without blocking the host on a filesystem read.
    try {
      await access(workerEntryPath())
    } catch {
      throw new Error(`Usage scan worker entry not found: ${workerEntryPath()}`)
    }
    if (requestedGeneration !== generation) {
      throw new Error('Usage scan worker stopped during initialization')
    }
  }
  sharedClient ??= new UsageScanWorkerClient({ workerFactory: defaultWorkerFactory })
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
  generation++
  const client = sharedClient
  sharedClient = null
  await client?.dispose()
}

export async function appendVibeUsageViaWorker(
  batch: VibeLedgerBatch
): Promise<[string, string][]> {
  const result = await (
    await getSharedClient()
  ).dispatch({ operation: 'appendVibeUsage', providerId: 'mistral-vibe', batch })
  if (result.operation !== 'appendVibeUsage') {
    throw new Error('Unexpected Vibe ledger write response')
  }
  return result.heads
}

export async function scanMistralVibeUsageFilesViaWorker(
  worktrees: UsageScanWorktreeRef[],
  sourceCache: UsageSourceCacheRef,
  homes: string[]
): Promise<{
  scanWarning?: string | null
  sessions: MistralVibeUsageSession[]
  dailyAggregates: MistralVibeUsageDailyAggregate[]
}> {
  const result = await (
    await getSharedClient()
  ).scan({
    operation: 'scan',
    providerId: 'mistral-vibe',
    worktrees,
    sourceCache,
    homes
  })
  if (result.operation !== 'scan' || result.providerId !== 'mistral-vibe') {
    throw new Error('Unexpected Mistral Vibe scan response')
  }
  return {
    sessions: result.sessions,
    dailyAggregates: result.dailyAggregates,
    scanWarning: result.scanWarning
  }
}
