import { access } from 'node:fs/promises'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { RetryableVibeLedgerError } from '../mistral-vibe/ledger-write-error'
import type {
  MistralVibeUsageDailyAggregate,
  MistralVibeUsageSession,
  VibeLedgerBatch
} from '../mistral-vibe/types'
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
  UsageScanWorkerClient,
  UsageScanWorkerUnavailableError
} from './usage-scan-worker-client'

// Keep built-entry layout and the shared singleton outside provider stores and the transport client.

export const USAGE_SCAN_WORKER_ENTRY_FILENAME = 'usage-scan-worker-entry.js'

class UsageWorkerSlot {
  private client?: Promise<UsageScanWorkerClient>
  private generation = 0

  get(): Promise<UsageScanWorkerClient> {
    if (!this.client) {
      const opening = this.open(this.generation).catch((error: unknown) => {
        if (this.client === opening) {
          this.client = undefined
        }
        throw error
      })
      this.client = opening
    }
    return this.client
  }

  private async open(generation: number): Promise<UsageScanWorkerClient> {
    const workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      USAGE_SCAN_WORKER_ENTRY_FILENAME
    )
    try {
      await access(workerPath)
    } catch (cause) {
      const reason = isDefinitiveAbsence(cause) ? 'not found' : 'inaccessible'
      throw new UsageScanWorkerUnavailableError(
        `Usage scan worker entry ${reason}: ${workerPath}`,
        { cause }
      )
    }
    if (generation !== this.generation) {
      throw new UsageScanWorkerUnavailableError('Usage scan worker stopped during initialization')
    }
    return new UsageScanWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(workerPath, {
          name: 'orca-usage-scan',
          workerData: { vibeHistoryOwner: true }
        })
    })
  }

  async stop(): Promise<void> {
    this.generation++
    const opening = this.client
    const client = await opening?.catch(() => null)
    await client?.dispose()
    // A replacement may start only after every resource owned by this worker retired.
    if (opening === this.client) {
      this.client = undefined
    }
  }
}

const scans = new UsageWorkerSlot()
// A synchronous scan or an exclusive cache migration cannot delay durable chat observations.
const ledgerWrites = new UsageWorkerSlot()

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
      (await scans.get()).scan(body.providerId === 'claude' ? { ...body, profileDirs } : body),
    worktrees,
    sourceCache
  )
}

export async function readClaudeChatTurnUsageViaWorker(
  turn: AutomationClaudeChatTurn,
  profileDirs: string[]
): Promise<ClaudeUsageSession | null> {
  return (await scans.get()).readClaudeChatTurn({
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
    async (body) => (await scans.get()).scan(body),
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
      (await scans.get()).scan(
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
    async (body) => (await scans.get()).scan(body),
    worktrees,
    sourceCache
  )
}

/** Split source records on the worker; return only report JSON and whether migration occurred. */
export async function splitUsageCacheFileViaWorker(
  request: UsageCacheSplitRequest
): Promise<UsageCacheSplitResult> {
  return (await scans.get()).splitCacheFile(request)
}

export async function stopUsageScanWorker(): Promise<void> {
  await Promise.all([scans.stop(), ledgerWrites.stop()])
}

export async function appendVibeUsageViaWorker(
  batch: VibeLedgerBatch
): Promise<[string, string][]> {
  const client = await ledgerWrites.get().catch((error: unknown) => {
    if (error instanceof UsageScanWorkerUnavailableError && !isDefinitiveAbsence(error.cause)) {
      throw new RetryableVibeLedgerError(error.message, { cause: error })
    }
    throw error
  })
  const result = await client.dispatch({
    operation: 'appendVibeUsage',
    providerId: 'mistral-vibe',
    batch
  })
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
    await scans.get()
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
