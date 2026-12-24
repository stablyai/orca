import type { WorkspaceCleanupRunTrigger } from '../../shared/workspace-cleanup/workspace-cleanup-run'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import { track } from './client'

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

/** One background pass deleting deleted chats' saved rows; reported once, if it did anything. */
export class DeletedChatsDiscardPass {
  failed = false
  private chats = 0
  private bytes = 0
  private readonly startedAt = performance.now()

  /** One writer page: the bytes it freed, and whether it was the chat's last. */
  note(page: { more: unknown }): void {
    this.bytes += 'bytes' in page && typeof page.bytes === 'number' ? page.bytes : 0
    this.chats += !page.more && 'discarded' in page && page.discarded === true ? 1 : 0
  }

  report(): void {
    if (this.chats === 0 && !this.failed) {
      return
    }
    track('deleted_chats_discard', {
      chats_bucket: countBucket(this.chats),
      bytes_bucket: bytesBucket(this.bytes),
      failed: this.failed,
      elapsed_ms_bucket: durationBucket(performance.now() - this.startedAt)
    })
  }
}
