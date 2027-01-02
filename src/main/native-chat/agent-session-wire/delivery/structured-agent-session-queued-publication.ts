import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueueBatchBlock,
  type AgentSessionQueuedMessage,
  type AgentSessionQueuePause
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import {
  journalDomainAdmittedPersonal,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  queuePauseHolding,
  queuePauseLiftOnItsWay,
  type DerivedQueuePause
} from '../../agent-session-journal/queued-messages/queued-message-pause'
import { queueBatchRevision } from '../../agent-session-journal/queued-messages/queue-batch-revision'
import { isUnpickedAgentMail } from './structured-agent-session-queued-send-pick'
import type { StructuredQueueGateInput } from './structured-agent-session-queued-gate'
import {
  markLimitHeld,
  pauseOverUsageLimit,
  queuePauseUsageLimitCut
} from './structured-agent-session-queued-gate'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { journalSubmissionIsPersonal } from '../../agent-session-journal/submissions/journal-submission-fold'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/current-work/journal-sql-work-answer'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredAgentSessionSendSwitchesAgent } from '#shared/agent-session/requests/structured-agent-session-send-delivery'
import { queueBatchCompatibility } from '#shared/agent-session/view/structured-agent-session-queue-batch'
import { queuedMessageShowsAsCard } from '../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'

export type QueuePublication = {
  queuedMessages: AgentSessionQueuedMessage[]
  queuePause: AgentSessionQueuePause | null
  /** Bridge the turn-end/handoff gap with the drain’s next card. */
  nextQueuedMessageId: string | null
}

/** Null: live authority no longer matches the work the gate was asked to read at. */
type QueueSendGate = (journal: AgentSessionJournal) => Promise<
  | (StructuredQueueGateInput & {
      state: ReturnType<StructuredAgentSessionObservedWork['queueState']>
      selected: QueuedMessageRow | null
    })
  | null
>

type QueueSendGateHost = StructuredAgentSessionCurrentWorkHost & {
  store: Pick<AgentSessionRecordStore, 'getRecord'>
  /** Whether clients show the chat's background work as running. */
  isMonitoring?: (sessionId: string) => boolean
} & Pick<StructuredAgentSessionHostDeps, 'hasOpenDispatch' | 'isProviderSwitchReleased'>

/** An open worker task holds a card picked for another agent. Shown background work keeps it next, so clients name that wait. */
function openTaskHoldsSwitch(
  host: QueueSendGateHost,
  record: AgentSessionRecord | null,
  card: QueuedMessageRow
): boolean {
  return (
    record !== null &&
    structuredAgentSessionSendSwitchesAgent(card.targetSelection?.agent, record.provider) &&
    (host.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()) &&
    host.hasOpenDispatch?.(record) === true &&
    host.isMonitoring?.(record.sessionId) !== true
  )
}

export function structuredQueueSendGate(
  host: QueueSendGateHost,
  sessionId: string,
  now: () => number,
  resolved?: StructuredAgentSessionObservedWork
): QueueSendGate {
  return async (journal) => {
    const at = now()
    // One attempt, at the resolved frame's own authority when there is one.
    const answer = await journal.queuedMessages.pickWithCustody(
      (facts) =>
        readJournalSqlWorkAnswerOnce(
          journal,
          () => captureHostStructuredAgentSessionWork(host, sessionId, journal),
          { kind: 'input', resolved: resolved?.readSource, allowSteer: false, now: at, facts },
          resolved?.readSource?.authority
        ),
      (read) => (read && 'card' in read.queue ? read.queue.custody : undefined)
    )
    if (!answer) {
      return null
    }
    const work = new StructuredAgentSessionObservedWork(journal, answer.state, journal.cursor())
    if ('failure' in answer.queue) {
      throw restoreJournalSqlFailure(answer.queue.failure)
    }
    const record = host.store.getRecord(sessionId)
    const { card } = answer.queue
    return {
      record,
      authority: captureHostStructuredAgentSessionWork(host, sessionId, journal),
      work,
      state: work.queueState(),
      selected: card && openTaskHoldsSwitch(host, record, card) ? null : card
    }
  }
}

/** Conversion holds are separate from queue pauses, which may cover only older cards. */
function computePublishedQueuedMessages(
  rows: readonly QueuedMessageRow[],
  pauses: readonly DerivedQueuePause[],
  picksApply: boolean
): AgentSessionQueuedMessage[] {
  const published: AgentSessionQueuedMessage[] = []
  const pausesKeptByRewind = pauses.filter(
    ({ reason }) => reason === 'stopped' || reason === 'restarted'
  )
  for (const row of rows) {
    if (row.state !== 'waiting' && row.state !== 'returned') {
      continue
    }
    const held = row.state === 'waiting' && row.holdReason !== null
    const steers =
      row.state === 'waiting' &&
      !held &&
      row.deliveryMode === 'steer' &&
      row.unattended === false &&
      row.body.command === undefined
    const { itemOwner } = row.body
    const returnedRejection = row.state === 'returned' ? row.returnedRejection : null
    let body = row.body
    if (itemOwner !== undefined) {
      const { itemOwner: _owner, ...wireBody } = body
      body = wireBody
    }
    published.push({
      messageId: row.messageId,
      position: row.position,
      body,
      state: row.state,
      queuePaused: queuePauseHolding(pauses, row) !== undefined,
      ...(queuePauseHolding(pausesKeptByRewind, row) ? { heldThroughRewind: true as const } : {}),
      ...(!journalDomainAdmittedPersonal(row) ? { unattended: true as const } : {}),
      ...(itemOwner ? { itemOwner } : {}),
      ...(held ? { paused: true as const } : {}),
      // Unknown stored reasons remain plain holds.
      ...(held && row.holdReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
        ? { pausedReason: row.holdReason }
        : {}),
      ...(row.state === 'returned' ? { returnedReason: row.returnedReason } : {}),
      ...(returnedRejection ? { returnedRejection } : {}),
      ...(steers ? { steers: true as const } : {}),
      ...(picksApply && row.state === 'waiting' && !row.body.command && isUnpickedAgentMail(row)
        ? { unpickedAgentMail: true as const }
        : {}),
      ...(picksApply && row.targetSelection ? { targetAgent: row.targetSelection.agent } : {})
    })
  }
  return published
}

type ListMemo = {
  key: string
  floor: string
  serialized: string
  list: AgentSessionQueuedMessage[]
  rows: QueuedMessageRow[]
  pauses: DerivedQueuePause[]
  /** Mail the list leaves out while its check runs; 'due' once that check ended. */
  leftOut?: 'checking' | 'due'
}
/** Stable identity avoids repeated serialization on token frames. */
const listMemos = new WeakMap<AgentSessionJournal, ListMemo>()
const publications = new WeakMap<AgentSessionJournal, QueuePublication>()
const batchSourceLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

/** A batch-only metadata change keeps the same image source relationships. */
export function queueBatchSourceList(cards: AgentSessionQueuedMessage[]) {
  return batchSourceLists.get(cards) ?? cards
}
const batchMemos = new WeakMap<
  AgentSessionQueuedMessage[],
  {
    key: string
    compatibility: AgentSessionQueueBatchBlock | undefined
    block: AgentSessionQueueBatchBlock | undefined
    list: AgentSessionQueuedMessage[]
  }
>()

function publishBatchBlock(
  { list, rows }: ListMemo,
  paused: boolean,
  record: Pick<AgentSessionRecord, 'provider' | 'providerSwitchedAtFence'> | null,
  currentBlock: AgentSessionQueueBatchBlock | undefined
): AgentSessionQueuedMessage[] {
  const first = list[0]
  if (!first?.batchRevision) {
    return list
  }
  const currentAgent = record?.provider
  const picksApply = isAgentSessionProviderSwitchReleased()
  const switchedAtFence = record?.providerSwitchedAtFence
  const key = `${Number(paused)}:${currentAgent ?? ''}:${Number(picksApply)}:${switchedAtFence ?? ''}`
  const prior = batchMemos.get(list)
  const same = prior?.key === key
  let compatibility = prior?.compatibility
  if (!same) {
    const shown = new Set(
      list
        .filter(
          (card) => queuedMessageShowsAsCard(card, paused) && !queuedMessageIsWaitingAgentMail(card)
        )
        .map((card) => card.messageId)
    )
    compatibility = queueBatchCompatibility(
      rows.filter((row) => shown.has(row.messageId)),
      currentAgent,
      picksApply,
      switchedAtFence
    ).block
  }
  const block = currentBlock ?? compatibility
  if (same && prior.block === block) {
    return prior.list
  }
  const next = !block
    ? list
    : prior?.block === block
      ? prior.list
      : [{ ...first, batchBlock: block }, ...list.slice(1)]
  if (next !== list) {
    batchSourceLists.set(next, list)
  }
  batchMemos.set(list, { key, compatibility, block, list: next })
  return next
}

/** A check ended: the next list shows all. True when the last one left mail out. */
export function showLeftOutMail(journal: AgentSessionJournal): boolean {
  const memo = listMemos.get(journal)
  if (memo?.leftOut === 'checking') {
    memo.leftOut = 'due'
  }
  return memo?.leftOut === 'due'
}

/** `checking`: the drain may be handing new mail to the running turn now. It is left out meanwhile,
 *  so mail taken at once is drawn only where it was taken; mail already published stays. */
async function publishedQueueRows(
  journal: AgentSessionJournal,
  checking: () => boolean
): Promise<ListMemo> {
  const picksApply = isAgentSessionProviderSwitchReleased()
  const queue = journal.queuedMessages
  const key = `${queue.revision()}:${Number(picksApply)}:${queue.releasedMailTurn ?? ''}`
  const floor = JSON.stringify(journal.reopenFloor())
  const memo = listMemos.get(journal)
  const leavesOut = (): boolean => memo?.leftOut !== 'due' && checking()
  if (memo && memo.key === key && memo.floor === floor && (!memo.leftOut || leavesOut())) {
    return memo
  }
  const leaves = leavesOut()
  // Both reads capture queue facts synchronously with the memo key.
  const [rows, pauses] = await Promise.all([queue.list(), queue.pauses()])
  if (leaves && !leavesOut()) {
    // The check ended meanwhile, so these rows may still hold mail it handed over.
    return publishedQueueRows(journal, checking)
  }
  const published = leaves ? publications.get(journal)?.queuedMessages : undefined
  const known = published && new Set(published.map((card) => card.messageId))
  const listed = known
    ? rows.filter(
        (row) => row.state !== 'waiting' || row.body.from === undefined || known.has(row.messageId)
      )
    : rows
  const list = computePublishedQueuedMessages(listed, pauses, picksApply)
  if (list.length >= 2) {
    list[0]!.batchRevision = queueBatchRevision(journal.physicalCursor().epoch, listed, pauses)
  }
  const serialized = JSON.stringify(list)
  const next = {
    key,
    floor,
    serialized,
    list: memo?.serialized === serialized ? memo.list : list,
    rows,
    pauses,
    ...(listed.length < rows.length ? { leftOut: 'checking' as const } : {})
  }
  listMemos.set(journal, next)
  return next
}

/** Compare presence first, including unknown reasons. */
function sameQueuePause(
  previous: { reason?: string } | null,
  next: { reason?: string } | null
): boolean {
  return (previous === null) === (next === null) && previous?.reason === next?.reason
}

/** `inLane`: the caller already holds the chat's command lane, which is not reentrant. Null when
 *  live authority moved during the read. */
export async function readQueuePublication(
  journal: AgentSessionJournal,
  gate: QueueSendGate,
  inLane = false,
  checking: () => boolean = () => false
): Promise<QueuePublication | null> {
  const read = async () => {
    const memo = await publishedQueueRows(journal, checking)
    const { rows: cardRows, pauses } = memo
    const personal = { queue: { cards: new Map(cardRows.map((row) => [row.messageId, row])) } }
    const limitCut = await queuePauseUsageLimitCut(journal, pauses, cardRows)
    // The input order indexes pending sends, so a held queue never rescans history.
    const input = await gate(journal)
    if (!input) {
      return null
    }
    const { state, record } = input
    // Nothing is awaited from the gate to the publish, so the answer cannot go stale between them.
    const { pause: resumable, limitOnly } = pauseOverUsageLimit(limitCut, pauses, cardRows, record)
    const pause =
      resumable &&
      !queuePauseLiftOnItsWay(
        resumable,
        state.owedSendingSubmissions,
        // Only the person's send lifts a Stop or restart hold; pending mail cannot hide the bar.
        (submission) =>
          resumable.reason === 'failed' || journalSubmissionIsPersonal(personal, submission)
      )
        ? resumable
        : null
    const working = input.work.activeTurnId() !== null || state.owedEnteredSubmissions.length > 0
    const shown =
      pause && pause.reason !== 'cleared' && (pause.reason !== 'failed' || !working)
        ? { reason: pause.reason }
        : null
    const queuePause = limitOnly ? null : shown
    const nextQueuedMessageId = input.selected?.messageId ?? null
    const batchBlock = !record
      ? 'unavailable'
      : isBotGroupMemberSession(record.sessionId)
        ? 'separate'
        : journal.queuedMessages.editLeases.hasActiveLease()
          ? 'editing'
          : undefined
    const list = publishBatchBlock(memo, resumable !== null && !limitOnly, record, batchBlock)
    const queuedMessages = limitOnly && shown ? markLimitHeld(list, batchSourceLists) : list
    const previous = publications.get(journal)
    if (
      previous &&
      previous.queuedMessages === queuedMessages &&
      sameQueuePause(previous.queuePause, queuePause) &&
      previous.nextQueuedMessageId === nextQueuedMessageId
    ) {
      return previous
    }
    const publication = { queuedMessages, queuePause, nextQueuedMessageId }
    publications.set(journal, publication)
    return publication
  }
  return inLane ? read() : journal.readInOrder(read)
}

/** Closing handles return no claim instead of failing streams/history reads. */
export async function tryReadQueuePublication(
  journal: AgentSessionJournal | undefined,
  gate: QueueSendGate,
  inLane = false,
  checking?: () => boolean
): Promise<QueuePublication | null | undefined> {
  try {
    return journal ? await readQueuePublication(journal, gate, inLane, checking) : undefined
  } catch {
    return undefined
  }
}
