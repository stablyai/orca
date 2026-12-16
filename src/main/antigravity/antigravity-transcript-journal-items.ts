// Compact journal item types, submission state collection, and failure helpers for Antigravity reconciliation.

import { setImmediate } from 'node:timers/promises'
import type { AgentJournalTurnLifecycleState } from '../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalTurnScope } from '../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  agyRecordedSlashCommandPrompt,
  digestAntigravityText,
  normalizeAntigravityText
} from './antigravity-transcript-prompt-digests'
import type {
  AntigravityJournalTurn,
  PositionedJournalItem
} from './antigravity-transcript-turn-matching'

export type CompactRootJournalItem =
  | {
      kind: 'turn'
      itemId: string
      sequence: number
      sequenceIndex: number
      turnId: string
      state: AgentJournalTurnLifecycleState
      outcome?: AgentJournalTurnOutcome
      userItemId?: string
      commandTurn: boolean
      importedTurn?: true
      ownership: 'own' | 'foreign' | 'minted'
    }
  | {
      kind: 'message'
      itemId: string
      sequence: number
      sequenceIndex: number
      role: 'user' | 'assistant'
      text: string
      hasNonText: boolean
      command: boolean
      scopedTurnId?: string
      ownLegacyStep: boolean
      foreignLegacyItem: boolean
      orcaClientMessageId?: string
    }
  | {
      kind: 'provider-output'
      itemId: string
      sequence: number
      sequenceIndex: number
      scopedTurnId?: string
    }
  | {
      kind: 'error-status'
      itemId: string
      sequence: number
      sequenceIndex: number
      scopedTurnId?: string
    }

export type CompactTurnItem = Extract<CompactRootJournalItem, { kind: 'turn' }>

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
  hasErrorStatus: boolean
}

/** True when a turn lifecycle row represents a failed or crashed turn rather than a user Stop. */
export function isFailedAntigravityTurn(turn: CompactTurnItem): boolean {
  return (
    turn.outcome === 'failure' ||
    ((turn.state === 'interrupted' || turn.state === 'unverifiable') &&
      turn.outcome !== 'cancellation')
  )
}

/** Converts an accumulated turn builder into a digest-backed AntigravityJournalTurn. */
export function finalizeAntigravityJournalTurn(entry: JournalTurnBuilder): AntigravityJournalTurn {
  const joinedAssist = normalizeAntigravityText(entry.assistantTexts.join('\n'))
  const normalizedUser = normalizeAntigravityText(entry.userText)
  const agyPrompt = agyRecordedSlashCommandPrompt(normalizedUser)
  const hasAssistText = joinedAssist.length > 0
  const importedOnly = entry.importedOnly
  const hasFailedOutcome = entry.turnItemIds.size > 0 ? entry.hasFailedTurn : entry.hasErrorStatus
  const unrecordedFailure =
    entry.userItemId !== null &&
    !importedOnly &&
    !hasAssistText &&
    !entry.hasProviderOutput &&
    hasFailedOutcome
  return {
    userItemId: entry.userItemId,
    userTextDigest: entry.userItemId !== null ? digestAntigravityText(normalizedUser) : null,
    userTextLength: normalizedUser.length,
    agyRecordedPrompt:
      agyPrompt === null
        ? null
        : { digest: digestAntigravityText(agyPrompt), length: agyPrompt.length },
    userTextEmpty: normalizedUser.length === 0,
    hasNonText: entry.hasNonText,
    importedOnly,
    hasAssistText,
    assistTextDigest: hasAssistText ? digestAntigravityText(joinedAssist) : null,
    startPosition: entry.startPosition,
    endPosition: entry.endPosition,
    turnItemIds: entry.turnItemIds,
    unansweredSteer:
      !hasAssistText &&
      (entry.notAnswered === true || (entry.sentMidTurn === true && entry.answeredSteer !== true)),
    unrecordedFailure
  }
}

/** Extracts compact error-status or non-assistant provider-output signals for turn classification. */
export function compactAntigravityJournalSignalItem(
  body: AgentJournalItemBody,
  item: {
    itemId: string
    sequence: number
    sequenceIndex?: number
    turnScope?: AgentJournalTurnScope
  }
): Extract<CompactRootJournalItem, { kind: 'error-status' | 'provider-output' }> | null {
  const kind =
    body.kind === 'status' && body.tone === 'error'
      ? 'error-status'
      : body.kind === 'message' && (body.role === 'reasoning' || body.role === 'tool')
        ? 'provider-output'
        : null
  if (!kind) {
    return null
  }
  return {
    kind,
    itemId: item.itemId,
    sequence: item.sequence,
    sequenceIndex: item.sequenceIndex ?? 0,
    ...(item.turnScope?.kind === 'turn' ? { scopedTurnId: item.turnScope.turnItemId } : {})
  }
}

/** Resolves dispatch states for bounded Orca submissions, flagging active pending/unknown sends. */
export async function collectAntigravitySubmissionStates(input: {
  rootItems: readonly CompactRootJournalItem[]
  history: StructuredAgentSessionHistoryJournal
  queuedSubmissionIds: Set<string>
  itemsPerYield: number
  signal: AbortSignal
}): Promise<{
  hasPendingOrUnknown: boolean
  rejectedSubmissionIds: Set<string>
  answeredSteerSubmissionIds: Set<string>
  notAnsweredSubmissionIds: Set<string>
}> {
  const rejectedSubmissionIds = new Set<string>()
  const answeredSteerSubmissionIds = new Set<string>()
  const notAnsweredSubmissionIds = new Set<string>()
  let submissionChecks = 0

  for (const item of input.rootItems) {
    if (item.kind !== 'message' || !item.orcaClientMessageId) {
      continue
    }
    const submission = await input.history.reads.submission(item.orcaClientMessageId)
    input.signal.throwIfAborted()
    if (submission) {
      if (submission.dispatchState === 'rejected') {
        rejectedSubmissionIds.add(item.itemId)
      } else if (isQueuedAgentJournalSubmission(submission)) {
        input.queuedSubmissionIds.add(item.itemId)
      } else if (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown') {
        return {
          hasPendingOrUnknown: true,
          rejectedSubmissionIds,
          answeredSteerSubmissionIds,
          notAnsweredSubmissionIds
        }
      } else if (submission.dispatchState === 'accepted') {
        if (submission.answeredInTurn != null) {
          answeredSteerSubmissionIds.add(item.itemId)
        }
        if (submission.notAnswered === 'stop' || submission.notAnswered === 'close') {
          notAnsweredSubmissionIds.add(item.itemId)
        }
      }
    }
    if (++submissionChecks % input.itemsPerYield === 0) {
      await setImmediate()
      input.signal.throwIfAborted()
    }
  }

  return {
    hasPendingOrUnknown: false,
    rejectedSubmissionIds,
    answeredSteerSubmissionIds,
    notAnsweredSubmissionIds
  }
}

function findCandidateIndexAtPosition(
  journalTurns: readonly AntigravityJournalTurn[],
  candidateIndices: readonly number[],
  item: PositionedJournalItem
): number | undefined {
  let lo = 0
  let hi = candidateIndices.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const idx = candidateIndices[mid]!
    if (compareAgentJournalItems(item, journalTurns[idx]!.startPosition) >= 0) {
      best = idx
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (
    best === -1 ||
    journalTurns[best]!.unrecordedFailure !== true ||
    (best + 1 < journalTurns.length &&
      compareAgentJournalItems(item, journalTurns[best + 1]!.startPosition) >= 0)
  ) {
    return undefined
  }
  return best
}

/** Clears unrecordedFailure on failed turns that produced non-message execution items. */
export async function clearUnrecordedFailureWithExecutionOutputs(input: {
  history: StructuredAgentSessionHistoryJournal
  journalTurns: AntigravityJournalTurn[]
  contextFloorSequence: number
  maxRows: number
  signal: AbortSignal
}): Promise<boolean> {
  const { history, journalTurns, contextFloorSequence, maxRows, signal } = input
  const candidateIndices: number[] = []
  const candidateByTurnItemId = new Map<string, number>()
  for (let index = 0; index < journalTurns.length; index++) {
    const turn = journalTurns[index]!
    if (turn.unrecordedFailure !== true) {
      continue
    }
    candidateIndices.push(index)
    for (const turnItemId of turn.turnItemIds) {
      candidateByTurnItemId.set(turnItemId, index)
    }
  }
  if (candidateIndices.length === 0) {
    return false
  }
  candidateIndices.sort((a, b) =>
    compareAgentJournalItems(journalTurns[a]!.startPosition, journalTurns[b]!.startPosition)
  )
  let remainingCandidates = candidateIndices.length
  const outputStop = new AbortController()
  const outputSignal = AbortSignal.any([signal, outputStop.signal])
  let outputVisitedRows = 0
  let outputTooLarge = false
  try {
    await history.reads.visitItems(
      {
        kinds: ['tool-call', 'diff', 'approval', 'question'],
        outputs: 'preview',
        signal: outputSignal
      },
      (_key, sequence, _body, linkage, item) => {
        if (++outputVisitedRows > maxRows) {
          outputTooLarge = true
          outputStop.abort()
          return
        }
        if (sequence <= contextFloorSequence) {
          return
        }
        const matchedIndex =
          item.turnScope?.kind === 'turn'
            ? candidateByTurnItemId.get(item.turnScope.turnItemId)
            : isRootAgentJournalItem(linkage)
              ? findCandidateIndexAtPosition(journalTurns, candidateIndices, item)
              : undefined
        if (matchedIndex !== undefined && journalTurns[matchedIndex]!.unrecordedFailure === true) {
          journalTurns[matchedIndex]!.unrecordedFailure = false
          if (--remainingCandidates === 0) {
            outputStop.abort()
          }
        }
      }
    )
  } catch (error) {
    if (!outputStop.signal.aborted || signal.aborted) {
      throw error
    }
  }
  return outputTooLarge
}
