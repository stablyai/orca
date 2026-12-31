// Command output stays off the reply timeline; only the command's result ends its turn.

import type { ClaudeCommandAnswer } from './claude-replay-turn-resolution'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  providerDiagnostic,
  type ProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { structuredCompactionOutcome } from '../../../native-chat/agent-session-wire/operations/structured-conversation-command-outcome'
import { claudeText } from '../journal/claude-structured-item-translation'
import { claudeResultFailure } from '../launch/claude-structured-provider-fallback'
import type { ClaudeCurrentTurn, ClaudeTurnEnd } from './claude-turn-lifecycle-item'
import { claudeSendEnded } from './claude-command-lifecycle'
import { isRootClaudeFrame } from './claude-turn-opening'
import type { ClaudeOpenTurn } from './claude-open-turn'
import type { ClaudeUsageLimits } from '../journal/claude-usage-limits'
import type { ClaudeAssistantFailures } from '../journal/claude-assistant-failures'
import {
  claudeCompactionIdentity,
  claudeCompactionSummary,
  claudeCompactionRow
} from '../journal/claude-journal-compactions'
import { agentSessionCompactionRow } from '#shared/agent-session/conversation-context/agent-session-compaction'

export type ClaudeCommandTurn = {
  identity: AgentJournalItemIdentity
  resultIdentity: AgentJournalItemIdentity
  sentUuid: string
  compacted: AgentJournalItemIdentity | null
  interruptRequested: boolean
  /** The boundary's row, with the sizes Claude reported. */
  compactedRow: AgentJournalItemBody | null
  failed: { detail?: ProviderDiagnostic } | null
  /** The hidden reply's sign-in notice, written only if the command's failure selects it. */
  notice: AgentJournalItemBody | null
  idle?: true
  /** An idle passed while Claude held the command queued; no other may follow. */
  heldAtIdle?: boolean
}

export type ClaudeCommandStart = StructuredAgentSessionCommandRun & {
  providerSessionId: string
  sentUuid: string
}

export function claudeCommandCurrentTurn(start: ClaudeCommandStart): ClaudeCurrentTurn {
  const { running } = start
  return {
    sessionId: start.providerSessionId,
    turnId: start.turnId,
    startedAt: running.startedAt ?? Date.now(),
    ...(running.requestedAt === undefined ? {} : { requestedAt: running.requestedAt }),
    userItemId: running.userItemId ?? agentJournalItemKey(start.identity),
    command: {
      identity: start.identity,
      resultIdentity: start.resultIdentity,
      sentUuid: start.sentUuid,
      compacted: null,
      interruptRequested: false,
      compactedRow: null,
      failed: null,
      notice: null,
      ...(start.idle ? { idle: true } : {})
    }
  }
}

/** Return true for command output that must stay off the reply timeline. */
function observeClaudeCommandFrame(
  command: ClaudeCommandTurn | null,
  message: Record<string, unknown>
): boolean {
  if (!command) {
    return false
  }
  if (command.compacted && command.compactedRow?.kind === 'status') {
    const summary = claudeCompactionSummary(message, command.compacted)
    if (summary && !command.compactedRow.compaction?.summary) {
      command.compactedRow = {
        ...command.compactedRow,
        compaction: { ...command.compactedRow.compaction, ...summary }
      }
    }
  }
  if (message.type === 'system' && isRootClaudeFrame(message)) {
    // A success status precedes compaction; only the boundary confirms history replacement.
    if (message.subtype === 'compact_boundary') {
      command.compacted ??= claudeCompactionIdentity(message)
      command.compactedRow ??= claudeCompactionRow(message)
    } else if (message.compact_result === 'failed') {
      const words = claudeText(message.compact_error)
      const detail = words === null ? undefined : providerDiagnostic(words, 'person')
      command.failed = detail ? { detail } : {}
    }
    return false
  }
  return (
    isRootClaudeFrame(message) &&
    (message.type === 'user' || message.type === 'assistant' || message.type === 'stream_event')
  )
}

/** Hidden command replies still carry this attempt's provider failure cause. */
export function absorbClaudeCommandFrame(
  {
    turn,
    usageLimits,
    assistantFailures
  }: {
    turn: ClaudeOpenTurn
    usageLimits: Pick<ClaudeUsageLimits, 'assistant'>
    assistantFailures: Pick<ClaudeAssistantFailures, 'notice'>
  },
  message: Record<string, unknown>,
  at: number
): boolean {
  const { command } = turn
  if (!observeClaudeCommandFrame(command, message)) {
    return false
  }
  if (command && claudeCommandAnswers(command, message)) {
    usageLimits.assistant(message, at, turn)
    command.notice ??= assistantFailures.notice(message)
  }
  return true
}

/** Whether this frame says Claude dropped a held command unstarted, which nothing else would end. */
export function claudeDropsHeldCommand(
  command: ClaudeCommandTurn | null,
  message: Record<string, unknown>
): boolean {
  if (
    !command?.heldAtIdle ||
    message.type !== 'command_lifecycle' ||
    message.command_uuid !== command.sentUuid
  ) {
    return false
  }
  command.heldAtIdle = message.state !== 'started'
  return claudeSendEnded(message.state)
}

/** Another reply ended while the command is queued: what was gathered so far belongs to that reply. */
export function releaseClaudeCommandEvidence(
  sink: StructuredAgentSessionEventSink,
  turn: ClaudeOpenTurn,
  usageLimits: Pick<ClaudeUsageLimits, 'forgetAttempt'>
): void {
  const { command } = turn
  if (!command) {
    return
  }
  if (command.compacted && command.compactedRow) {
    sink.appendItem(command.compacted, command.compactedRow, {
      turnScope: turn.turnScope,
      lifecycle: true
    })
    sink.publish()
  }
  command.compacted = command.compactedRow = command.failed = command.notice = null
  turn.usageLimitEvidence = null
  usageLimits.forgetAttempt(turn.usageLimitAttempt)
}

/** Frames without an input UUID predate correlation; one naming another input is not this command's. */
function claudeCommandAnswers(
  command: ClaudeCommandTurn,
  message: Record<string, unknown>
): boolean {
  const answers = claudeText(message.user_message_uuid)
  return answers === null || answers === command.sentUuid
}

export function claudeCommandEnd(
  command: ClaudeCommandTurn,
  message: Record<string, unknown>,
  completedAt: number,
  answer?: ClaudeCommandAnswer
): { end: ClaudeTurnEnd; row: AgentJournalItemBody | null } | null {
  if (answer === 'waits' || (answer !== 'own' && !claudeCommandAnswers(command, message))) {
    return null
  }
  // Stopped and finished compactions can both return success; use compaction evidence.
  const shown = claudeResultFailure(message)
  const verdict = structuredCompactionOutcome({
    compacted: command.compacted !== null,
    interruptRequested: command.interruptRequested,
    failed: command.failed ?? (shown ? {} : null)
  })
  const durationMs = message.duration_ms
  const end: ClaudeTurnEnd = {
    state: verdict.outcome === 'cancellation' ? 'interrupted' : 'completed',
    completedAt,
    outcome: verdict.outcome,
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? { durationMs }
      : {})
  }
  if (verdict.outcome === 'success') {
    const row = command.compactedRow ?? agentSessionCompactionRow()
    return {
      end,
      row:
        command.idle && row.kind === 'status'
          ? { ...row, compaction: { ...row.compaction, idle: true } }
          : row
    }
  }
  // Provider fallback already renders error results.
  return verdict.failure && !shown
    ? {
        end,
        row: {
          kind: 'status',
          ...agentSessionFailureWords(verdict.failure, {
            surface: 'row',
            agentName: TUI_AGENT_DISPLAY_NAMES.claude
          }),
          tone: 'error'
        }
      }
    : { end, row: null }
}
