import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import type { claudeResultFailure } from '../launch/claude-structured-provider-fallback'
import { claudeResultOutcome } from '../turns/claude-result-outcome'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type ProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { providerContextFullFailure } from '#shared/agent-session/failures/provider-context-full'
import { quotedProviderDetail } from '#shared/agent-session/failures/agent-session-failure-quoted-detail'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'

export function claudeCompactionIdentity(
  message: Record<string, unknown>
): AgentJournalItemIdentity | null {
  const sessionId = claudeText(message.session_id)
  const uuid = claudeText(message.uuid)
  return message.type === 'system' &&
    message.subtype === 'compact_boundary' &&
    isRootClaudeFrame(message) &&
    sessionId &&
    uuid
    ? { provider: 'claude', sessionId, uuid }
    : null
}

/** The compaction row for a boundary, with the sizes Claude reported: the live stream spells them
 *  snake_case, the saved transcript camelCase. */
export function claudeCompactionRow(message: Record<string, unknown>) {
  const live = claudeRecord(message.compact_metadata)
  const saved = claudeRecord(message.compactMetadata)
  return agentSessionCompactionRow(
    live?.pre_tokens ?? saved?.preTokens,
    live?.post_tokens ?? saved?.postTokens
  )
}

export function journalClaudeCompaction(
  { sink, turn }: Pick<ClaudeMessageJournalContext, 'sink' | 'turn'>,
  message: Record<string, unknown>,
  observedAt: number
): boolean {
  if (message.type === 'system' && message.compact_result === 'failed') {
    holdClaudeAutoCompactionFailure(turn, message)
    return false
  }
  if (message.type !== 'system' || message.subtype !== 'compact_boundary') {
    return false
  }
  // Commands already publish their confirmed result; child compaction does not replace root history.
  if (turn.command || !isRootClaudeFrame(message)) {
    return true
  }
  const identity = claudeCompactionIdentity(message)
  if (identity) {
    // The boundary UUID upserts the same durable row on duplicate delivery or resume.
    sink.appendItem(identity, claudeCompactionRow(message), {
      turnScope: turn.turnScope,
      observedAt,
      lifecycle: true
    })
    sink.publish()
  }
  return true
}

type HeldCompactionFailure = {
  turnId: string | null
  identity: AgentJournalItemIdentity
  body: AgentJournalItemBody
  detail: ProviderDiagnostic | undefined
  rawError: string | null
}

/** Per turn writer: the automatic compaction failure its turn's ending decides on. */
const heldFailures = new WeakMap<ClaudeOpenTurn, HeldCompactionFailure>()

/** Claude reports a failed automatic compaction on a status frame; the turn's ending decides
 *  whether it is shown. */
function holdClaudeAutoCompactionFailure(
  turn: ClaudeOpenTurn,
  message: Record<string, unknown>
): void {
  const sessionId = claudeText(message.session_id)
  const uuid = claudeText(message.uuid)
  if (turn.command || !isRootClaudeFrame(message) || !sessionId || !uuid) {
    return
  }
  const words = claudeText(message.compact_error)
  const detail = words === null ? undefined : providerDiagnostic(words, 'person')
  heldFailures.set(turn, {
    turnId: turn.id,
    identity: { provider: 'claude', sessionId, uuid },
    detail,
    rawError: words,
    body: {
      kind: 'status',
      ...agentSessionFailureWords(agentSessionFailureFact('compactionFailed', { detail }), {
        surface: 'row',
        agentName: TUI_AGENT_DISPLAY_NAMES.claude
      }),
      tone: 'error'
    }
  })
}

export type ClaudePendingAutoCompactionFailure = HeldCompactionFailure

function resultAlreadyReportsCompactionError(
  held: HeldCompactionFailure,
  displayedResultText: string | null
): boolean {
  const raw = held.rawError?.trim()
  const quoted = held.detail ? quotedProviderDetail(held.detail.text) : ''
  if (
    !raw ||
    !quoted ||
    !displayedResultText ||
    held.body.kind !== 'status' ||
    !held.body.text.includes(quoted)
  ) {
    return false
  }
  const marker = displayedResultText.toLowerCase().indexOf('compaction failed:')
  return (
    marker !== -1 &&
    displayedResultText
      .slice(marker + 'compaction failed:'.length)
      .trim()
      .includes(raw)
  )
}

/** At a root result: consumes the turn's held compaction failure, returning the full-context
 *  result display when confirmed, or the pending row to emit after final result selection. */
export function takeClaudeAutoCompactionFailure(
  turn: ClaudeOpenTurn,
  message: Record<string, unknown>
): {
  contextFull: ReturnType<typeof claudeResultFailure>
  pending: ClaudePendingAutoCompactionFailure | null
} {
  const held = heldFailures.get(turn)
  if (!held || held.turnId !== turn.id) {
    return { contextFull: null, pending: null }
  }
  heldFailures.delete(turn)
  // Claude also reports compactions it declined (too_few_groups) or a Stop cut as failed and
  // carries on; only a turn that then failed was hurt by it.
  if (claudeResultOutcome(message) !== 'failure') {
    return { contextFull: null, pending: null }
  }
  // Claude's other reasons leave the chat able to go on.
  const full =
    held.detail?.text === 'exhausted' &&
    providerContextFullFailure({
      code:
        message.terminal_reason === 'prompt_too_long' ? 'prompt_too_long' : message.api_error_type,
      status: message.api_error_status,
      message: message.result
    })
  if (full) {
    const failure = { ...full, detail: held.detail }
    return {
      contextFull: {
        display: { ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' }
      },
      pending: null
    }
  }
  return { contextFull: null, pending: held }
}

/** Writes the pending compaction failure unless the actually displayed result row repeats it. */
export function writePendingClaudeAutoCompactionFailure(
  sink: ClaudeMessageJournalContext['sink'],
  turnScope: AgentJournalTurnScope,
  pending: ClaudePendingAutoCompactionFailure,
  displayedResultText: string | null
): void {
  if (!resultAlreadyReportsCompactionError(pending, displayedResultText)) {
    sink.appendItem(pending.identity, pending.body, { turnScope })
  }
}
