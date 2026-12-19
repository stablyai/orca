// Failure classification and execution-output checks for Antigravity reconciliation.

import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalExecutionOutputProbe } from '../native-chat/agent-session-journal/journal-lifecycle-reads'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { AntigravityJournalView } from './antigravity-transcript-journal-view'
import type { CompactRootJournalItem } from './antigravity-transcript-journal-turns'
import {
  agyRecordedSlashCommandPrompt,
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityJournalTurn,
  PositionedJournalItem
} from './antigravity-transcript-turn-matching'

export type JournalTurnBuilder = {
  userItemId: string | null
  userText: string
  hasNonText: boolean
  importedOnly: boolean
  ignoredCompact: boolean
  assistantTexts: string[]
  startPosition: PositionedJournalItem
  endPosition: PositionedJournalItem
  turnItemIds: Set<string>
  sentMidTurn?: boolean
  answeredSteer?: boolean
  notAnswered?: boolean
  hasProviderOutput: boolean
  hasFailedTurn: boolean
  successWindow?: AntigravityJournalTurn['successWindow']
  hasErrorStatus: boolean
}

export const emptyAntigravityJournalView = (
  hasActiveWork: boolean,
  tooLarge: boolean,
  hasRows: boolean,
  contextFloorSequence: number,
  hasPriorConversation: boolean
): Omit<AntigravityJournalView, 'physicalCursor'> => ({
  hasActiveWork,
  tooLarge,
  hasRows,
  contextFloorSequence,
  hasPriorConversation,
  conversationFloorPosition: null,
  queuedSubmissionIds: new Set<string>(),
  journalTurns: [],
  keptStepRevisions: new Map()
})

export function classifyAntigravityTurnResult(turn: AgentJournalTurnLifecycle) {
  const outcome = readAgentJournalTurnOutcome(turn)
  const failed =
    outcome === 'failure' ||
    ((turn.state === 'interrupted' || turn.state === 'unverifiable') && outcome !== 'cancellation')
  const sentAt = turn.requestedAt ?? turn.startedAt
  const successWindow =
    turn.state === 'completed' &&
    outcome === 'success' &&
    sentAt !== undefined &&
    turn.completedAt !== undefined
      ? { sentAt, completedAt: turn.completedAt }
      : undefined
  return { failed, successWindow }
}

export function recordAntigravitySignalItem(
  body: AgentJournalItemBody,
  item: Pick<AgentJournalRenderItem, 'itemId' | 'sequence' | 'sequenceIndex' | 'turnScope'>,
  rootItems: CompactRootJournalItem[],
  turnsWithProviderOutput: Set<string>
): boolean {
  const scoped = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
  const isOutput = body.kind === 'message' && (body.role === 'reasoning' || body.role === 'tool')
  const isError =
    !scoped &&
    body.kind === 'status' &&
    (body.tone === 'error' || body.failure?.kind === 'usageLimitReached')
  if (!isOutput && !isError) {
    return false
  }
  if (isOutput && scoped) {
    turnsWithProviderOutput.add(scoped)
  } else {
    rootItems.push({
      kind: 'signal',
      signal: isOutput ? 'provider-output' : 'error-status',
      itemId: item.itemId,
      sequence: item.sequence,
      sequenceIndex: item.sequenceIndex ?? 0
    })
  }
  return true
}

export function finalizeAntigravityJournalTurn(e: JournalTurnBuilder): AntigravityJournalTurn {
  const assist = normalizeAntigravityText(e.assistantTexts.join('\n'))
  const user = normalizeAntigravityText(e.userText)
  const agy = agyRecordedSlashCommandPrompt(user)
  const hasAssistText = assist.length > 0
  const unrecordedFailure =
    e.userItemId !== null &&
    !e.importedOnly &&
    e.answeredSteer !== true &&
    !hasAssistText &&
    !e.hasProviderOutput &&
    (e.turnItemIds.size > 0 ? e.hasFailedTurn : e.hasErrorStatus)
  return {
    userItemId: e.userItemId,
    userTextDigest: e.userItemId !== null ? digestAntigravityText(user) : null,
    userTextLength: user.length,
    agyRecordedPrompt: agy ? { digest: digestAntigravityText(agy), length: agy.length } : null,
    userTextEmpty: user.length === 0,
    hasNonText: e.hasNonText,
    importedOnly: e.importedOnly,
    hasAssistText,
    assistTextDigest: hasAssistText ? digestAntigravityText(assist) : null,
    startPosition: e.startPosition,
    endPosition: e.endPosition,
    turnItemIds: e.turnItemIds,
    successWindow: e.turnItemIds.size === 1 ? e.successWindow : undefined,
    unansweredSteer:
      !hasAssistText &&
      (e.notAnswered === true || (e.sentMidTurn === true && e.answeredSteer !== true)),
    ...(unrecordedFailure ? { unrecordedFailure: true as const } : {})
  }
}

/** Lazily clears unrecordedFailure on turns that produced execution items via indexed SQL probes. */
export async function clearUnrecordedFailureWithExecutionOutputs(
  history: StructuredAgentSessionHistoryJournal,
  turns: AntigravityJournalTurn[],
  afterSequence: number,
  signal: AbortSignal
): Promise<void> {
  if (!turns.some((t) => t.unrecordedFailure === true)) {
    return
  }
  const scopedTurns: JournalExecutionOutputProbe['scopedTurns'][number][] = []
  const unscopedSpans: JournalExecutionOutputProbe['unscopedSpans'][number][] = []
  const order = turns
    .map((_, i) => i)
    .sort((a, b) => compareAgentJournalItems(turns[a]!.startPosition, turns[b]!.startPosition))
  order.forEach((idx, s) => {
    const cur = turns[idx]!
    if (cur.unrecordedFailure !== true) {
      return
    }
    cur.turnItemIds.forEach((turnItemId) => scopedTurns.push({ index: idx, turnItemId }))
    const p = cur.startPosition
    const n = order[s + 1] !== undefined ? turns[order[s + 1]!]!.startPosition : undefined
    if (!n || compareAgentJournalItems(p, n) !== 0) {
      unscopedSpans.push({
        index: idx,
        startSequence: p.sequence,
        startSequenceIndex: p.sequenceIndex ?? 0,
        ...(n ? { endSequence: n.sequence, endSequenceIndex: n.sequenceIndex ?? 0 } : {})
      })
    }
  })
  const matched = await history.reads.executionOutputMatches(
    { afterSequence, scopedTurns, unscopedSpans },
    signal
  )
  for (const i of matched) {
    turns[i]!.unrecordedFailure = false
  }
}
