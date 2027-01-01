// Captures a bounded journal snapshot and resolves submission states for Antigravity reconciliation.

import { setImmediate } from 'node:timers/promises'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  clearUnrecordedFailureWithExecutionOutputs,
  emptyAntigravityJournalView as emptyView
} from './antigravity-transcript-failed-turns'
import { laterBoundary, readAntigravityJournalRows } from './antigravity-transcript-journal-rows'
import {
  buildAntigravityJournalTurns,
  type CompactRootJournalItem
} from './antigravity-transcript-journal-turns'
import {
  captureOptimisticJournalSnapshot,
  type AntigravityJournalTurn,
  type PositionedJournalItem
} from './antigravity-transcript-turn-matching'

const ITEMS_PER_YIELD = 256

export type AntigravityJournalView = {
  physicalCursor: { epoch: string; sequence: number }
  hasActiveWork: boolean
  tooLarge: boolean
  hasRows: boolean
  contextFloorSequence: number
  hasPriorConversation: boolean
  conversationFloorPosition: PositionedJournalItem | null
  queuedSubmissionIds: ReadonlySet<string>
  journalTurns: readonly AntigravityJournalTurn[]
  keptStepRevisions: ReadonlyMap<string, { revision: number; bodyDigest: string }>
}

type AntigravityJournalViewInput = {
  sessionId: string
  providerSessionId: string
  hasPriorConversation: boolean
  history: StructuredAgentSessionHistoryJournal
  signal: AbortSignal
}

type CompactTurnItem = Extract<CompactRootJournalItem, { kind: 'turn' }>

/** What is going on in the chat now, before any of its rows are read. */
async function readOpenWork({ history, signal }: AntigravityJournalViewInput) {
  const [inputBatch, runningTurn, contextFloor, hasRows] = await Promise.all([
    history.reads.input({
      kind: 'batch',
      reads: [{ kind: 'unsettled-submissions' }, { kind: 'first-queued' }]
    }),
    history.reads.runningTurn({ root: true, signal }),
    history.reads.contextFloor(),
    history.reads.hasItems(signal)
  ])
  signal.throwIfAborted()
  const [unsettledResult, firstQueuedResult] = inputBatch.results
  const unsettled =
    unsettledResult?.kind === 'unsettled-submissions' ? unsettledResult.submissions : []
  return {
    hasActiveWork: unsettled.length > 0 || runningTurn !== null,
    firstQueued: firstQueuedResult?.kind === 'first-queued' ? firstQueuedResult.submission : null,
    contextFloorSequence: contextFloor?.sequence ?? 0,
    hasRows
  }
}

/** Finds the chat's turns, and where another conversation last had its say. */
async function indexTurns(
  rootItems: readonly CompactRootJournalItem[],
  switchPosition: PositionedJournalItem | null,
  signal: AbortSignal
) {
  const turnById = new Map<string, CompactTurnItem>()
  const turnByUserItemId = new Map<string, CompactTurnItem>()
  const commandTurnItemIds = new Set<string>()
  let priorBoundaryPosition = switchPosition
  for (let index = 0; index < rootItems.length; index++) {
    const item = rootItems[index]!
    if (item.kind === 'turn' && item.commandTurn) {
      commandTurnItemIds.add(item.itemId)
    } else if (item.kind === 'turn') {
      turnById.set(item.itemId, item)
      if (item.userItemId) {
        turnByUserItemId.set(item.userItemId, item)
      }
      if (item.ownership === 'foreign') {
        priorBoundaryPosition = laterBoundary(priorBoundaryPosition, item)
      }
    } else if (item.kind === 'message' && item.foreignLegacyItem) {
      priorBoundaryPosition = laterBoundary(priorBoundaryPosition, item)
    }
    if ((index + 1) % ITEMS_PER_YIELD === 0) {
      await setImmediate()
      signal.throwIfAborted()
    }
  }
  return { turnById, turnByUserItemId, commandTurnItemIds, priorBoundaryPosition }
}

/** Sorts the messages sent from Orca by what became of them; null while one may still be sent. */
async function sortSubmissions(
  rootItems: readonly CompactRootJournalItem[],
  queuedSubmissionIds: Set<string>,
  { history, signal }: AntigravityJournalViewInput
) {
  const rejectedSubmissionIds = new Set<string>()
  const answeredSteerSubmissionIds = new Set<string>()
  const notAnsweredSubmissionIds = new Set<string>()
  // Check bounded visited orca submissions directly so admitted-then-rejected sends are excluded.
  let submissionChecks = 0
  for (const item of rootItems) {
    if (item.kind !== 'message' || !item.orcaClientMessageId) {
      continue
    }
    const submission = await history.reads.submission(item.orcaClientMessageId)
    signal.throwIfAborted()
    if (submission) {
      if (submission.dispatchState === 'rejected') {
        rejectedSubmissionIds.add(item.itemId)
      } else if (isQueuedAgentJournalSubmission(submission)) {
        queuedSubmissionIds.add(item.itemId)
      } else if (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown') {
        return null
      } else if (submission.dispatchState === 'accepted') {
        if (submission.answeredInTurn != null) {
          answeredSteerSubmissionIds.add(item.itemId)
        }
        if (submission.notAnswered === 'stop' || submission.notAnswered === 'close') {
          notAnsweredSubmissionIds.add(item.itemId)
        }
      }
    }
    if (++submissionChecks % ITEMS_PER_YIELD === 0) {
      await setImmediate()
      signal.throwIfAborted()
    }
  }
  return {
    rejectedSubmissionIds,
    queuedSubmissionIds,
    answeredSteerSubmissionIds,
    notAnsweredSubmissionIds
  }
}

async function readView(
  input: AntigravityJournalViewInput
): Promise<Omit<AntigravityJournalView, 'physicalCursor'>> {
  const { history, signal } = input
  const { hasActiveWork, firstQueued, contextFloorSequence, hasRows } = await readOpenWork(input)
  if (hasActiveWork) {
    return emptyView(true, false, hasRows, contextFloorSequence, input.hasPriorConversation)
  }
  const queuedSubmissionIds = new Set<string>()
  if (firstQueued) {
    queuedSubmissionIds.add(agentJournalSubmissionKey(firstQueued.clientMessageId))
  }

  const rows = await readAntigravityJournalRows(input, contextFloorSequence)
  if (!rows) {
    return emptyView(false, true, hasRows, contextFloorSequence, input.hasPriorConversation)
  }
  const { rootItems, turnsWithProviderOutput, keptStepRevisions } = rows
  rootItems.sort(compareAgentJournalItems)

  const turns = await indexTurns(rootItems, rows.priorBoundaryPosition, signal)
  const hasForeignHistory = input.hasPriorConversation || turns.priorBoundaryPosition !== null
  const submissions = await sortSubmissions(rootItems, queuedSubmissionIds, input)
  if (!submissions) {
    return emptyView(true, false, hasRows, contextFloorSequence, hasForeignHistory)
  }

  const { conversationFloorPosition, journalTurns } = await buildAntigravityJournalTurns({
    rootItems,
    ...turns,
    ...submissions,
    turnsWithProviderOutput,
    hasForeignHistory,
    signal
  })
  await clearUnrecordedFailureWithExecutionOutputs(
    history,
    journalTurns,
    contextFloorSequence,
    signal
  )
  return {
    hasActiveWork: false,
    tooLarge: false,
    hasRows,
    contextFloorSequence,
    hasPriorConversation: hasForeignHistory,
    conversationFloorPosition,
    queuedSubmissionIds,
    journalTurns,
    keptStepRevisions
  }
}

export async function readAntigravityJournalView(
  input: AntigravityJournalViewInput
): Promise<AntigravityJournalView> {
  return captureOptimisticJournalSnapshot(input.history, () => readView(input), input.signal)
}
