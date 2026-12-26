import type { JournalInputIndexStorage } from './journal-index-storage'
import { memoryJournalInputIndexStorage } from '../in-memory/journal-memory-input-index-storage'
import { journalInputOrder } from './journal-input-order'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalSubmission,
  AgentJournalStatusItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readCodexErrorWillRetry } from '../../../codex/app-server/codex-structured-thread-facts'
import type { JournalInputSource } from './journal-input-source-schema'
import {
  journalInputSourceBody,
  journalInputSourceFamily,
  journalInputSourceSequence,
  journalInputSourceScope
} from './journal-input-source'
import type { JournalQueueRow } from '../queued-messages/journal-queue-events'
import type { JournalReducerState } from '../projection/journal-reducer'
import type {
  JournalItemRow,
  JournalRow,
  JournalStopEvent,
  JournalSubmissionRow,
  JournalDispatchRow,
  JournalTombstoneRow
} from '../durable-rows/journal-row-schema'
import { foldQueuedHandOffInDoubt } from '../submissions/journal-submission-fold'
import { queuedHandOffOutcome } from '../projection/journal-dispatch-settlement'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

export type JournalInputWork = {
  allowsObservation: () => boolean
  owesSend: (submission: AgentJournalSubmission) => boolean
  generationEnded: (submission: AgentJournalSubmission) => boolean
}

export type JournalInputEnd =
  | { kind: 'item'; turnId: string | null }
  | { kind: 'stop'; event: NonNullable<JournalTombstoneRow['stopEvent']> }

export function createJournalInputObligations(
  storage: JournalInputIndexStorage = memoryJournalInputIndexStorage
) {
  return {
    sources: storage.map<string, JournalInputSource>('inputs.sources'),
    rejections: storage.map<string, JournalDispatchRow | AgentJournalSubmission>(
      'inputs.rejections'
    ),
    presentations: storage.map<string, JournalDispatchRow | JournalQueueRow | QueuedMessageRow>(
      'inputs.presentations'
    ),
    handovers: storage.map<string, JournalDispatchRow>('inputs.handovers'),
    echoes: storage.set<string>('inputs.echoes'),
    candidates: storage.map<string, AgentJournalSubmission>('inputs.candidates'),
    ends: storage.map<string, JournalInputEnd>('inputs.ends'),
    ended: storage.set<string>('inputs.ended'),
    revision: 0
  }
}

function recordSubmittedSource(state: JournalReducerState, row: JournalSubmissionRow): void {
  state.inputs.sources.set(row.clientMessageId, row)
  const family = journalInputSourceFamily(row)
  const prior = family && journalInputOrder(state).familyOriginal(family)
  if (prior) {
    state.inputs.candidates.delete(prior.clientMessageId)
  }
  journalInputOrder(state).refreshLink(row.clientMessageId)
}

/** A handover joins the turn its input is scoped to, while that turn runs and the row names none. */
function recordHandover(state: JournalReducerState, row: JournalDispatchRow): void {
  const { handovers, sources } = state.inputs
  const body = journalInputSourceBody(sources.get(row.clientMessageId))
  const scope = body && state.derivedTurnScope.scopeFor(body)
  const joinsRunningTurn =
    scope?.kind === 'turn' &&
    readAgentJournalTurn(state.items.get(scope.turnItemId)?.body)?.state === 'running' &&
    row.turnScope?.kind !== 'turn'
  handovers.delete(row.clientMessageId)
  handovers.set(row.clientMessageId, joinsRunningTurn ? { ...row, turnScope: scope } : row)
}

/** A queued hand-off whose outcome is in doubt keeps the rejection and stays undecided. */
function foldRejectedHandOff(state: JournalReducerState, row: JournalDispatchRow): void {
  const send = state.submissions.get(row.clientMessageId)
  if (
    send &&
    journalInputSourceFamily(state.inputs.sources.get(row.clientMessageId)) &&
    queuedHandOffOutcome(send) === 'inDoubt'
  ) {
    state.normalizedHandOffs.add(row.clientMessageId)
    state.inputs.rejections.set(row.clientMessageId, row)
    foldQueuedHandOffInDoubt(send)
  }
}

function foldQueuedInput(
  state: JournalReducerState,
  { recovers, attempt }: Extract<JournalQueueRow['change'], { op: 'queued' }>
): void {
  if (recovers) {
    state.inputs.candidates.delete(recovers)
    state.inputs.revision++
  }
  if (attempt) {
    refreshJournalInputCandidate(state, attempt)
  }
}

/** Whether an ended turn answered this input, by its scope, its opening message, or else its order. */
function inputBelongsToEndedTurn(
  state: JournalReducerState,
  item: JournalItemRow,
  userItemId: string | undefined,
  send: AgentJournalSubmission,
  latestSequence: number
): boolean {
  const handover = state.inputs.handovers.get(send.clientMessageId)
  const source = state.inputs.sources.get(send.clientMessageId)
  const sentAt =
    handover?.seq ??
    (send.handoverRecorded ? Infinity : (journalInputSourceSequence(source) ?? Infinity))
  if (item.seq <= sentAt) {
    return false
  }
  const scope = handover?.turnScope ?? journalInputSourceScope(source)
  if (scope?.kind === 'turn') {
    const endedTurnItemId =
      item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : item.itemId
    return scope.turnItemId === endedTurnItemId
  }
  return userItemId
    ? userItemId === agentJournalSubmissionKey(send.clientMessageId)
    : sentAt === latestSequence
}

function foldItemEnd(state: JournalReducerState, item: JournalItemRow): void {
  if (item.agentId || state.items.get(item.itemId)?.body !== item.body) {
    return
  }
  const input = state.inputs
  const turn = readAgentJournalTurn(item.body)
  const ended =
    (turn && turn.state !== 'running' && turn.state !== 'unverifiable') ||
    (item.body.kind === 'status' && providerAttemptEnded(item.body.providerFrame))
  if (turn || ended) {
    input.ends.set(item.itemId, { kind: 'item', turnId: turn?.turnId ?? null })
  }
  if (!ended) {
    return
  }
  const candidates = state.queries.candidatesForFence(
    state,
    item.executionOwner ?? item.ownerFence ?? item.fence
  )
  const latestSequence = candidates.reduce(
    (last, send) =>
      Math.max(last, input.handovers.get(send.clientMessageId)?.seq ?? send.submittedSequence ?? 0),
    0
  )
  for (const send of candidates) {
    if (
      inputBelongsToEndedTurn(state, item, turn?.userItemId, send, latestSequence) &&
      !input.ended.has(send.clientMessageId)
    ) {
      input.ended.add(send.clientMessageId)
      input.revision++
    }
  }
}

function readHandoverTurnId(
  state: JournalReducerState,
  handover: JournalDispatchRow
): string | null | undefined {
  if (handover.turnScope?.kind !== 'turn') {
    return undefined
  }
  const { turnItemId } = handover.turnScope
  const end = state.inputs.ends.get(turnItemId)
  return end?.kind === 'item'
    ? end.turnId
    : readAgentJournalTurn(state.items.get(turnItemId)?.body)?.turnId
}

function foldStop(
  state: JournalReducerState,
  row: JournalTombstoneRow,
  event: JournalStopEvent
): void {
  const input = state.inputs
  const previous = input.ends.get(row.itemId)
  if (previous?.kind === 'stop' && JSON.stringify(previous.event) === JSON.stringify(event)) {
    return
  }
  input.ends.set(row.itemId, { kind: 'stop', event })
  for (const send of state.queries.candidatesForHandoverFence(state, row.fence)) {
    const handover = input.handovers.get(send.clientMessageId)
    if (
      handover &&
      handover.fence === row.fence &&
      row.seq > handover.seq &&
      event.reason === 'user-stop' &&
      (!event.turnId || readHandoverTurnId(state, handover) === event.turnId) &&
      !input.ended.has(send.clientMessageId)
    ) {
      input.ended.add(send.clientMessageId)
    }
  }
  input.revision++
}

/** Reconstructed source ownership is independent of the replaceable render timeline. */
export function foldJournalInputObligations(
  state: JournalReducerState,
  row: JournalRow,
  dispatchApplies = true
): void {
  switch (row.kind) {
    case 'epoch':
      return
    case 'submission':
      recordSubmittedSource(state, row)
      refreshJournalInputCandidate(state, row.clientMessageId)
      return
    case 'dispatch':
      if (!dispatchApplies) {
        return
      }
      if (row.state === 'pending') {
        recordHandover(state, row)
      } else if (row.state === 'rejected') {
        foldRejectedHandOff(state, row)
      }
      refreshJournalInputCandidate(state, row.clientMessageId)
      return
    case 'queue':
      if (row.change.op === 'queued') {
        foldQueuedInput(state, row.change)
      }
      return
    case 'item':
      foldItemEnd(state, row)
      return
    case 'lifecycle-batch':
      for (const mutation of row.mutations) {
        if (mutation.kind === 'item') {
          foldItemEnd(state, { ...row, ...mutation, kind: 'item' })
        }
      }
      return
    case 'tombstone':
      if (row.stopEvent) {
        foldStop(state, row, row.stopEvent)
      }
  }
}

function providerAttemptEnded(frame: AgentJournalStatusItem['providerFrame']): boolean {
  if (
    frame?.provider !== 'codex' ||
    frame.kind !== 'notification:error' ||
    frame.payload.truncated
  ) {
    return false
  }
  try {
    return !readCodexErrorWillRetry(JSON.parse(frame.payload.head))
  } catch {
    return false
  }
}

export function refreshJournalInputCandidate(state: JournalReducerState, id: string): void {
  const send = state.submissions.get(id)
  const family = journalInputSourceFamily(state.inputs.sources.get(id))
  if (
    send &&
    (send.dispatchState === 'pending' || send.dispatchState === 'unknown') &&
    (!family || journalInputOrder(state).familyOriginal(family)?.clientMessageId === id)
  ) {
    state.inputs.candidates.set(id, send)
  } else {
    state.inputs.candidates.delete(id)
  }
  state.inputs.revision++
}

export function journalInputPresentationMember(
  state: JournalReducerState,
  itemId: string
): boolean {
  // Renders ask this of every row on each commit; parsing each key froze main in big chats (#40682).
  if (state.inputs.rejections.size === 0) {
    return true
  }
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider !== 'orca' ||
    !state.inputs.rejections.has(identity.clientMessageId) ||
    state.inputs.presentations.has(identity.clientMessageId)
  )
}
