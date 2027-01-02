import type { WorkspaceCleanupRunTrigger } from '#shared/workspace-cleanup/workspace-cleanup-run'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type {
  DeletedChatsDiscardFailureReason,
  DeletedChatsDiscardStage
} from '#shared/telemetry/schemas/telemetry-deleted-chats-event-schemas'
import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'
import { isSqliteCorruption, isSqliteDriverError } from '../sqlite/sqlite-read-failure'
import { JOURNAL_READER_START_TIMEOUT_CODE } from '../native-chat/agent-session-journal/journal-sql-failure'
import {
  JOURNAL_WRITER_EXITED_CODE,
  JournalIndeterminateWriteError
} from '../native-chat/agent-session-journal/sql-writer/journal-sql-owner-worker'
import {
  isBackgroundRefreshSuspended,
  systemPowerGeneration
} from '../power/system-power-lifecycle'
import { isHostStoppingOrShuttingDown } from '../host/host-shutdown-state'
import { isRoutineCleanupFilteringActive, track } from './client'
import { HEALTH_SAMPLE_RATE } from './event-sampling'

type CleanupRunProps = EventProps<'chat_history_cleanup_run'>
type CountBucket = CleanupRunProps['nested_parents_bucket']
type CleanupBytesBucket = CleanupRunProps['claude_bytes_bucket']
type DurationBucket = CleanupRunProps['elapsed_ms_bucket']

export type ChatHistoryCleanupOutcome = CleanupRunProps['outcome']
export type ChatHistoryCleanupKeptReason = CleanupRunProps['top_kept_reason']
export type ChatHistoryCleanupAgentTotals = {
  deleted: number
  bytes: number
  kept: number
  failed: number
}
export type ChatHistoryCleanupTelemetry = {
  outcome: Exclude<ChatHistoryCleanupOutcome, 'timed_out' | 'failed'>
  nestedParents: number
  outOfScope: number
  agents: {
    orcaChats: ChatHistoryCleanupAgentTotals
    claude: ChatHistoryCleanupAgentTotals
    codex: ChatHistoryCleanupAgentTotals
    otherAgents: ChatHistoryCleanupAgentTotals
  }
  topKeptReason: ChatHistoryCleanupKeptReason
}

const EMPTY_AGENT_TOTALS: ChatHistoryCleanupAgentTotals = {
  deleted: 0,
  bytes: 0,
  kept: 0,
  failed: 0
}

function countBucket(value: number): CountBucket {
  return value <= 0
    ? '0'
    : value <= 10
      ? '1_10'
      : value <= 100
        ? '11_100'
        : value <= 1000
          ? '101_1000'
          : value <= 10_000
            ? '1001_10000'
            : 'gt_10000'
}

function durationBucket(ms: number): DurationBucket {
  return ms < 1000
    ? 'lt_1s'
    : ms < 10_000
      ? '1s_10s'
      : ms < 60_000
        ? '10s_1m'
        : ms < 600_000
          ? '1m_10m'
          : ms < 3_600_000
            ? '10m_1h'
            : 'gte_1h'
}

function bytesBucket(bytes: number): EventProps<'deleted_chats_discard'>['bytes_bucket'] {
  const mb = bytes / 1_000_000
  return mb < 10
    ? 'lt_10mb'
    : mb < 100
      ? '10mb_100mb'
      : mb < 1000
        ? '100mb_1gb'
        : mb < 10_000
          ? '1gb_10gb'
          : 'gte_10gb'
}

function cleanupBytesBucket(bytes: number): CleanupBytesBucket {
  return bytes <= 0 ? '0' : bytesBucket(bytes)
}

export function reportChatHistoryCleanupRun(run: {
  trigger: WorkspaceCleanupRunTrigger | 'retry'
  outcome: ChatHistoryCleanupOutcome
  orcaChatsOn: boolean
  transcriptsOn: boolean
  telemetry?: ChatHistoryCleanupTelemetry
  elapsedMs: number
}): void {
  if (run.outcome === 'skipped_no_nested_parents') {
    return
  }
  const agents = run.telemetry?.agents
  const orcaChats = agents?.orcaChats ?? EMPTY_AGENT_TOTALS
  const claude = agents?.claude ?? EMPTY_AGENT_TOTALS
  const codex = agents?.codex ?? EMPTY_AGENT_TOTALS
  const otherAgents = agents?.otherAgents ?? EMPTY_AGENT_TOTALS
  const deleted = orcaChats.deleted + claude.deleted + codex.deleted + otherAgents.deleted
  const hasFailure =
    orcaChats.failed > 0 || claude.failed > 0 || codex.failed > 0 || otherAgents.failed > 0
  if (
    run.outcome === 'completed' &&
    !hasFailure &&
    (deleted <= 0 || isRoutineCleanupFilteringActive())
  ) {
    return
  }
  track('chat_history_cleanup_run', {
    trigger: run.trigger,
    outcome: run.outcome,
    orca_chats_on: run.orcaChatsOn,
    transcripts_on: run.transcriptsOn,
    nested_parents_bucket: countBucket(run.telemetry?.nestedParents ?? 0),
    orca_chats_deleted_bucket: countBucket(orcaChats.deleted),
    orca_chats_bytes_bucket: cleanupBytesBucket(orcaChats.bytes),
    orca_chats_kept_bucket: countBucket(orcaChats.kept),
    orca_chats_failed_bucket: countBucket(orcaChats.failed),
    claude_deleted_bucket: countBucket(claude.deleted),
    claude_bytes_bucket: cleanupBytesBucket(claude.bytes),
    claude_kept_bucket: countBucket(claude.kept),
    claude_failed_bucket: countBucket(claude.failed),
    codex_deleted_bucket: countBucket(codex.deleted),
    codex_bytes_bucket: cleanupBytesBucket(codex.bytes),
    codex_kept_bucket: countBucket(codex.kept),
    codex_failed_bucket: countBucket(codex.failed),
    other_agents_deleted_bucket: countBucket(otherAgents.deleted),
    other_agents_bytes_bucket: cleanupBytesBucket(otherAgents.bytes),
    other_agents_kept_bucket: countBucket(otherAgents.kept),
    other_agents_failed_bucket: countBucket(otherAgents.failed),
    out_of_scope_bucket: countBucket(run.telemetry?.outOfScope ?? 0),
    top_kept_reason: run.telemetry?.topKeptReason ?? 'none',
    elapsed_ms_bucket: durationBucket(run.elapsedMs)
  })
}

const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6
const SQLITE_NOMEM = 7
const SQLITE_DISK_ERRCODES = new Set([8, 10, 14])

function errorCode(error: unknown): string | undefined {
  return error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function sqlitePrimaryErrcode(error: unknown): number | null {
  if (
    !isSqliteDriverError(error) ||
    typeof error !== 'object' ||
    error === null ||
    !('errcode' in error)
  ) {
    return null
  }
  const { errcode } = error
  return typeof errcode === 'number' && Number.isFinite(errcode) ? errcode & 0xff : null
}

/** Classifies discard failures from error classes and codes only, never message text. */
function classifyDeletedChatsDiscardFailure(
  stage: DeletedChatsDiscardStage,
  error: unknown
): DeletedChatsDiscardFailureReason {
  if (storageCapacityErrorCode(error) !== null) {
    return 'disk_full'
  }
  const chain = error instanceof Error && error.cause !== undefined ? [error, error.cause] : [error]
  let writerStopped = false
  for (const current of chain) {
    const code = errorCode(current)
    if (code === JOURNAL_READER_START_TIMEOUT_CODE) {
      return 'reader_start_timeout'
    }
    if (isSqliteCorruption(current)) {
      return 'database_damaged'
    }
    const primary = sqlitePrimaryErrcode(current)
    if (primary === SQLITE_BUSY || primary === SQLITE_LOCKED) {
      return 'database_busy'
    }
    if (primary === SQLITE_NOMEM) {
      return 'unexpected'
    }
    if (primary !== null && SQLITE_DISK_ERRCODES.has(primary)) {
      return 'disk_error'
    }
    if (current instanceof JournalIndeterminateWriteError || code === JOURNAL_WRITER_EXITED_CODE) {
      writerStopped = true
    }
  }
  if (stage === 'find') {
    return 'reader_stopped'
  }
  return writerStopped ? 'writer_stopped' : 'unexpected'
}

/** One background pass deleting deleted chats' saved rows; reported once, if it did anything. */
export class DeletedChatsDiscardPass {
  stage: DeletedChatsDiscardStage = 'find'
  private failed = false
  private failedStage: DeletedChatsDiscardStage | undefined
  private failureReason: DeletedChatsDiscardFailureReason | undefined
  private chats = 0
  private bytes = 0
  private readonly startedAt = performance.now()
  private readonly powerGeneration = systemPowerGeneration()

  constructor(private readonly stopped?: AbortSignal) {}

  /** One writer page: the bytes it freed, and whether it was the chat's last. */
  note(page: { more: unknown }): void {
    this.bytes += 'bytes' in page && typeof page.bytes === 'number' ? page.bytes : 0
    this.chats += !page.more && 'discarded' in page && page.discarded === true ? 1 : 0
  }

  fail(error: unknown): void {
    if (
      this.stopped?.aborted ||
      isHostStoppingOrShuttingDown() ||
      isBackgroundRefreshSuspended() ||
      systemPowerGeneration() !== this.powerGeneration
    ) {
      return
    }
    this.failed = true
    this.failedStage = this.stage
    this.failureReason = classifyDeletedChatsDiscardFailure(this.stage, error)
  }

  report(): void {
    if (this.chats === 0 && !this.failed) {
      return
    }
    track('deleted_chats_discard', {
      chats_bucket: countBucket(this.chats),
      bytes_bucket: bytesBucket(this.bytes),
      failed: this.failed,
      ...(this.failed && this.failedStage && this.failureReason
        ? { stage: this.failedStage, failure_reason: this.failureReason }
        : {}),
      sample_rate: HEALTH_SAMPLE_RATE,
      elapsed_ms_bucket: durationBucket(performance.now() - this.startedAt)
    })
  }
}
