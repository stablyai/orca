import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import type { claudeResultFailure } from '../launch/claude-structured-provider-fallback'
import { claudeResultOutcome } from '../turns/claude-result-outcome'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import {
  agentSessionFailureFact,
  MAX_PROVIDER_DIAGNOSTIC_CHARS,
  providerDiagnostic,
  type ProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  isClaudeCompactionReason
} from '#shared/agent-session/failures/agent-session-failure-words'
import { providerContextFullFailure } from '#shared/agent-session/failures/provider-context-full'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  agentSessionCompactionRow,
  compactionSummary,
  compactionIdentifier
} from '../../../../shared/agent-session/conversation-context/agent-session-compaction'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

export function claudeCompactionIdentity(
  message: Record<string, unknown>
): Extract<AgentJournalItemIdentity, { provider: 'claude' }> | null {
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

// Claude marks the saved summary explicitly. The stream only flags a synthetic user message.
export function claudeCompactionSummary(
  frame: Record<string, unknown>,
  boundary: AgentJournalItemIdentity
) {
  if (
    boundary.provider !== 'claude' ||
    frame.type !== 'user' ||
    frame.isSidechain === true ||
    !isRootClaudeFrame(frame) ||
    (frame.session_id ?? frame.sessionId) !== boundary.sessionId ||
    (frame.parentUuid != null && frame.parentUuid !== boundary.uuid) ||
    (frame.isCompactSummary !== true && frame.isSynthetic !== true)
  ) {
    return undefined
  }
  const message = claudeRecord(frame.message)
  if (message?.role !== 'user') {
    return undefined
  }
  const { content } = message
  const text = Array.isArray(content)
    ? content
        .map((part: unknown) => {
          const block = claudeRecord(part)
          return block?.type === 'text' ? claudeText(block.text) : null
        })
        .filter(Boolean)
        .join('\n')
    : claudeText(content)
  return frame.isCompactSummary === true ||
    text?.startsWith('This session is being continued from a previous conversation')
    ? compactionSummary(text)
    : undefined
}

const pendingSummaries = new WeakMap<
  ClaudeOpenTurn,
  {
    identity: AgentJournalItemIdentity
    row: ReturnType<typeof claudeCompactionRow>
    turnId: string | null
    observedAt: number
  }
>()

/** The compaction row for a boundary, with the sizes Claude reported: the live stream spells them
 *  snake_case, the saved transcript camelCase. */
export function claudeCompactionRow(message: Record<string, unknown>) {
  const live = claudeRecord(message.compact_metadata)
  const saved = claudeRecord(message.compactMetadata)
  const trigger = live?.trigger ?? saved?.trigger
  const firstKeptId = compactionIdentifier(
    claudeRecord(live?.preserved_segment)?.head_uuid ??
      claudeRecord(saved?.preservedSegment)?.headUuid
  )
  const model = compactionIdentifier(live?.model ?? saved?.model)
  return agentSessionCompactionRow(
    live?.pre_tokens ?? saved?.preTokens,
    live?.post_tokens ?? saved?.postTokens,
    undefined,
    {
      provider: 'Claude',
      measurement: 'boundary',
      ...(trigger === 'auto' || trigger === 'manual' ? { trigger } : {}),
      ...(firstKeptId ? { firstKeptId } : {}),
      ...(model ? { model } : {})
    }
  )
}

export function journalClaudeCompaction(
  { sink, turn }: Pick<ClaudeMessageJournalContext, 'sink' | 'turn'>,
  message: Record<string, unknown>,
  observedAt: number
): boolean {
  const pending = pendingSummaries.get(turn)
  if (pending && isRootClaudeFrame(message)) {
    pendingSummaries.delete(turn)
    const summary = pending.turnId === turn.id && claudeCompactionSummary(message, pending.identity)
    if (summary) {
      sink.appendItem(
        pending.identity,
        {
          ...pending.row,
          compaction: { ...pending.row.compaction, ...summary }
        },
        { turnScope: turn.turnScope, observedAt: pending.observedAt, lifecycle: true }
      )
      sink.publish()
      return true
    }
  }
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
    const row = claudeCompactionRow(message)
    pendingSummaries.set(turn, { identity, row, turnId: turn.id, observedAt })
    sink.appendItem(identity, row, {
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
    // A bounded prefix alone cannot prove that two provider errors are the same.
    detail: detail?.text === words?.trim() ? detail : undefined,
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

function repeatsCompaction(detail: ProviderDiagnostic | undefined, display: unknown): boolean {
  if (!detail || typeof display !== 'string' || isClaudeCompactionReason(detail.text)) {
    return false
  }
  for (const marker of display.matchAll(/\bcompaction failed:\s*/gi)) {
    const start = marker.index + marker[0].length
    const end = start + detail.text.length
    if (
      display.startsWith(detail.text, start) &&
      (end === display.length || display[end] === '\n')
    ) {
      return true
    }
  }
  return false
}

/** At a root result: writes the turn's held compaction failure when the turn failed, or returns how
 *  the result itself reads when the chat is full. */
export function writeClaudeAutoCompactionFailure(
  sink: ClaudeMessageJournalContext['sink'],
  turn: ClaudeOpenTurn,
  message: Record<string, unknown>,
  shown: ReturnType<typeof claudeResultFailure>,
  onlyIfStopped: (identity: AgentJournalItemIdentity, body: AgentJournalItemBody) => void
): ReturnType<typeof claudeResultFailure> {
  const held = heldFailures.get(turn)
  if (!held || held.turnId !== turn.id) {
    return null
  }
  heldFailures.delete(turn)
  // Claude also reports compactions it declined (too_few_groups) or a Stop cut as failed and
  // carries on; only a turn that then failed was hurt by it.
  if (claudeResultOutcome(message) === 'failure') {
    // Claude's other reasons leave the chat able to go on.
    const full =
      shown &&
      held.detail?.text === 'exhausted' &&
      providerContextFullFailure({
        code:
          message.terminal_reason === 'prompt_too_long'
            ? 'prompt_too_long'
            : message.api_error_type,
        status: message.api_error_status,
        // Claude 2.1.358 separates the failure from its compaction detail with a middle dot.
        message: claudeText(message.result)
          ?.slice(0, MAX_PROVIDER_DIAGNOSTIC_CHARS)
          .split(/\s\u00b7\s/, 1)[0]
      })
    if (full || repeatsCompaction(held.detail, shown?.display)) {
      onlyIfStopped(held.identity, held.body)
    } else {
      sink.appendItem(held.identity, held.body, { turnScope: turn.turnScope })
    }
    if (full) {
      const failure = { ...full, detail: held.detail }
      return {
        display: { ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' }
      }
    }
  }
  return null
}
