import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../records/agent-session-fork'
import {
  isAgentSessionRewindTarget,
  isPreStartWithdrawnRewindSubmission,
  isProvenUnwrittenRewindSubmission,
  savedRewindKeys
} from './agent-session-rewind'
import { readAgentJournalTurn } from '../records/agent-session-turn-record'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type {
  AgentJournalPosition,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../journal/agent-session-journal-item-key'
import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from '../../journal/agent-session-journal-position'
import { isStructuredAgentSessionStopNote } from '../../view/structured-agent-session-stop-note-identity'
import { isStructuredAgentSessionStartFailureRow } from '../../failures/structured-agent-session-start-failure-row-key'
import {
  agentSessionContextFloorSequence,
  isAgentSessionContextClear
} from '../../conversation-context/agent-session-context-clear'
import { agentJournalSubmissionProvenUnwritten } from '../../requests/agent-session-queued-submission'
import { classifyDispatchRejection } from '../../requests/structured-agent-session-dispatch-rejection'

/** User messages past `floor` the host can rewind to; pre-start withdrawn targets require host support on both portable and native agents. */
export function agentSessionRewindTargetIds(
  {
    items,
    submissions
  }: Pick<StructuredAgentSessionState, 'submissions'> & {
    items: readonly AgentJournalRenderItem[]
  },
  floor: number,
  portable = false,
  allowPreStartWithdrawn = false
): ReadonlySet<string> {
  // Fast path (#70292): avoid extra Map/Set allocations when withdrawn rewinds are disabled or absent.
  let withdrawn: Set<string> | null = null
  if (allowPreStartWithdrawn) {
    for (const submission of submissions) {
      if (isPreStartWithdrawnRewindSubmission(submission)) {
        ;(withdrawn ??= new Set()).add(agentJournalSubmissionKey(submission.clientMessageId))
      }
    }
  }
  const openers = turnOpeners(items)
  const openerFor = (turn: string): string | undefined => openers.get(turn)
  const keys = savedRewindKeys(submissions)
  const maxProviderPos = withdrawn !== null ? maxProviderPosition(items, submissions) : undefined
  const firstRejected =
    withdrawn !== null && portable
      ? firstVisibleRejectedPosition(items, submissions, floor)
      : undefined
  return new Set(
    items
      .filter((item) => {
        if (item.sequence <= floor || !isAgentSessionRewindTarget(item, openerFor)) {
          return false
        }
        const pos = agentJournalItemPosition(item)
        if (portable) {
          if (!keys.omitted.has(item.itemId)) {
            return true
          }
          if (withdrawn === null || !withdrawn.has(item.itemId)) {
            return false
          }
          const suffixUnwritten =
            maxProviderPos === undefined ||
            maxProviderPos === null ||
            compareAgentJournalPositions(pos, maxProviderPos) > 0
          // Fail closed when portable fresh-session fallback would drop an earlier visible rejected send.
          return suffixUnwritten || isNotAfterFirstRejected(pos, item.itemId, firstRejected)
        }
        if (
          (!keys.hasSubmission(item.itemId) &&
            parseAgentJournalItemKey(item.itemId)?.provider !== 'orca') ||
          keys.nativeIdentity(item.itemId) !== null
        ) {
          return true
        }
        return (
          maxProviderPos !== undefined &&
          withdrawn !== null &&
          withdrawn.has(item.itemId) &&
          (maxProviderPos === null || compareAgentJournalPositions(pos, maxProviderPos) > 0)
        )
      })
      .map((item) => item.itemId)
  )
}

function isNotAfterFirstRejected(
  pos: AgentJournalPosition,
  itemId: string,
  firstRejected: { position: AgentJournalPosition; itemId: string } | null | undefined
): boolean {
  if (!firstRejected) {
    return true
  }
  const order = compareAgentJournalPositions(pos, firstRejected.position)
  return order < 0 || (order === 0 && itemId === firstRejected.itemId)
}

function earlierRejectedPosition(
  current: { position: AgentJournalPosition; itemId: string } | null,
  candidate: { position: AgentJournalPosition; itemId: string }
): { position: AgentJournalPosition; itemId: string } {
  return current === null || compareAgentJournalPositions(candidate.position, current.position) < 0
    ? candidate
    : current
}

function rejectedSubmissionSequence(submission: AgentJournalSubmission): number | undefined {
  const { acceptedSequence, submittedSequence } = submission
  if (acceptedSequence !== undefined && submittedSequence !== undefined) {
    return Math.max(acceptedSequence, submittedSequence)
  }
  return submittedSequence ?? acceptedSequence
}

function isHiddenRejectedQueuedHandOff(submission: AgentJournalSubmission): boolean {
  return (
    submission.queuedMessageId !== undefined &&
    classifyDispatchRejection(submission).verdict === null &&
    !agentJournalSubmissionProvenUnwritten(submission)
  )
}

function firstTrimmedRejectedPosition(
  unloaded: ReadonlyMap<string, AgentJournalSubmission>,
  floor: number,
  minLoadedSequence: number,
  earliest: { position: AgentJournalPosition; itemId: string } | null
): { position: AgentJournalPosition; itemId: string } | null {
  for (const [itemId, submission] of unloaded) {
    if (isHiddenRejectedQueuedHandOff(submission)) {
      continue
    }
    const sequence = rejectedSubmissionSequence(submission)
    if (sequence !== undefined && sequence > floor && sequence < minLoadedSequence) {
      earliest = earlierRejectedPosition(earliest, {
        position: { sequence, index: 0 },
        itemId
      })
    }
  }
  return earliest
}

function firstVisibleRejectedPosition(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  floor: number
): { position: AgentJournalPosition; itemId: string } | null {
  const rejectedByItemId = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    if (submission.dispatchState === 'rejected') {
      rejectedByItemId.set(agentJournalSubmissionKey(submission.clientMessageId), submission)
    }
  }
  if (rejectedByItemId.size === 0 || items.length === 0) {
    return null
  }
  let earliest: { position: AgentJournalPosition; itemId: string } | null = null
  let minLoadedSequence = items[0]!.sequence
  for (const item of items) {
    if (item.sequence < minLoadedSequence) {
      minLoadedSequence = item.sequence
    }
    if (rejectedByItemId.delete(item.itemId) && item.sequence > floor) {
      earliest = earlierRejectedPosition(earliest, {
        position: agentJournalItemPosition(item),
        itemId: item.itemId
      })
    }
  }
  return firstTrimmedRejectedPosition(rejectedByItemId, floor, minLoadedSequence, earliest)
}

function maxProviderPosition(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): AgentJournalPosition | null {
  const submissionByItemId = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    submissionByItemId.set(agentJournalSubmissionKey(submission.clientMessageId), submission)
  }
  const itemById = new Map<string, AgentJournalRenderItem>()
  for (const item of items) {
    itemById.set(item.itemId, item)
  }
  let maxPos: AgentJournalPosition | null = null
  const advance = (position: AgentJournalPosition): void => {
    if (maxPos === null || compareAgentJournalPositions(position, maxPos) > 0) {
      maxPos = position
    }
  }
  for (const item of items) {
    if (!itemNeverReachedProvider(item, submissionByItemId)) {
      advance(agentJournalItemPosition(item))
    }
  }
  for (const submission of submissions) {
    if (isProvenUnwrittenRewindSubmission(submission)) {
      continue
    }
    const item = itemById.get(agentJournalSubmissionKey(submission.clientMessageId))
    if (
      !item &&
      (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown')
    ) {
      return { sequence: Number.POSITIVE_INFINITY, index: Number.POSITIVE_INFINITY }
    }
    if (item) {
      advance(agentJournalItemPosition(item))
      continue
    }
    const seq = Math.max(
      submission.acceptedSequence ?? Number.NEGATIVE_INFINITY,
      submission.submittedSequence ?? Number.NEGATIVE_INFINITY
    )
    if (Number.isFinite(seq)) {
      advance({ sequence: seq, index: Number.POSITIVE_INFINITY })
    } else if (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown') {
      return { sequence: Number.POSITIVE_INFINITY, index: Number.POSITIVE_INFINITY }
    }
  }
  return maxPos
}

function itemNeverReachedProvider(
  item: AgentJournalRenderItem,
  submissionByItemId: ReadonlyMap<string, AgentJournalSubmission>
): boolean {
  if (
    parseAgentJournalItemKey(item.itemId)?.provider !== 'orca' ||
    item.turnScope?.kind === 'turn' ||
    isAgentSessionContextClear(item.body)
  ) {
    return false
  }
  if (item.body.kind === 'status') {
    return (
      isStructuredAgentSessionStopNote(item.itemId) ||
      isStructuredAgentSessionStartFailureRow(item.itemId)
    )
  }
  if (item.body.kind === 'message' && item.body.role === 'user') {
    const submission = submissionByItemId.get(item.itemId)
    return submission !== undefined && isProvenUnwrittenRewindSubmission(submission)
  }
  return false
}

function turnOpeners(items: readonly AgentJournalRenderItem[]): Map<string, string> {
  const openers = new Map<string, string>()
  for (const item of items) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener) {
      openers.set(item.itemId, opener)
    }
  }
  return openers
}

/** Rewind stays after inherited history, the latest /clear and the host's context floor. */
export function agentSessionRewindContextFloor(
  state: Pick<StructuredAgentSessionState, 'epoch'> & { items: readonly AgentJournalRenderItem[] },
  contextFloor: AgentJournalCursor | undefined
): number {
  let floor = agentSessionContextFloorSequence(contextFloor, state.epoch)
  for (const item of state.items) {
    if (
      isAgentSessionContextClear(item.body) ||
      (item.body.kind === 'status' &&
        item.body.presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION)
    ) {
      floor = Math.max(floor, item.sequence)
    }
  }
  return floor
}
