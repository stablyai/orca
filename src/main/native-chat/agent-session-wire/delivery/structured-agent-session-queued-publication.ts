import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage,
  type AgentSessionQueuedMessagePausedReason,
  type AgentSessionQueuePause
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  queueBatchRevision,
  queuePauseLiftOnItsWay,
  visibleResumableQueuePause,
  type DerivedQueuePause
} from '../../agent-session-journal/queued-messages/queued-message-pause'
import {
  publishBatchBlock,
  queueBatchSourceList
} from './structured-agent-session-queued-batch-publication'
import { structuredQueuePauses } from './structured-agent-session-queued-pause'
import type { StructuredQueueGateInput } from './structured-agent-session-queued-gate'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { journalSubmissionIsPersonal } from '../../agent-session-journal/submissions/journal-submission-fold'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/journal-sql-work-answer'
import { isProviderSwitchAllowedForRecord } from '../operations/structured-agent-session-direct-switch'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'

export type QueuePublication = {
  queuedMessages: AgentSessionQueuedMessage[]
  queuePause: AgentSessionQueuePause | null
  /** Bridge the turn-end/handoff gap with the drain’s next card. */
  nextQueuedMessageId: string | null
}

/** Null: live authority no longer matches the work the gate was asked to read at. */
type QueueSendGate = (
  journal: AgentSessionJournal,
  cards: readonly QueuedMessageRow[]
) => Promise<
  | (StructuredQueueGateInput & {
      work: StructuredAgentSessionObservedWork
      state: ReturnType<StructuredAgentSessionObservedWork['queueState']>
      selected: QueuedMessageRow | null
      picksApply: boolean
    })
  | null
>

type GateHost = StructuredAgentSessionCurrentWorkHost & {
  store: Pick<AgentSessionRecordStore, 'getRecord'>
  isProviderSwitchReleased?: () => boolean
  isBotHome?: (workspaceId: string) => boolean
}

export function structuredQueueSendGate(
  host: GateHost,
  sessionId: string,
  now: () => number,
  resolved?: StructuredAgentSessionObservedWork
): QueueSendGate {
  return async (journal, cards) => {
    // One attempt, at the resolved frame's own authority when there is one.
    const answer = await readJournalSqlWorkAnswerOnce(
      journal,
      () => captureHostStructuredAgentSessionWork(host, sessionId, journal),
      {
        kind: 'input',
        resolved: resolved?.readSource,
        allowSteer: false,
        now: now(),
        facts: journal.queuedMessages.facts(journal.queuedMessages.answerMail(cards))
      },
      resolved?.readSource?.authority
    )
    if (!answer) {
      return null
    }
    const work = new StructuredAgentSessionObservedWork(journal, answer.state, journal.cursor())
    if ('failure' in answer.queue) {
      throw restoreJournalSqlFailure(answer.queue.failure)
    }
    const record = host.store.getRecord(sessionId)
    return {
      record,
      authority: captureHostStructuredAgentSessionWork(host, sessionId, journal),
      work,
      state: work.queueState(),
      selected: answer.queue.card,
      picksApply: isProviderSwitchAllowedForRecord(host, record)
    }
  }
}

/** Waiting and returned rows only. `paused` is a per-card hold (a failed conversion); a person's
 *  Stop pauses the queue, published once beside it. */
function computePublishedQueuedMessages(
  rows: readonly QueuedMessageRow[],
  publishTargetAgent: boolean
): AgentSessionQueuedMessage[] {
  const published: AgentSessionQueuedMessage[] = []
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
    let body = row.body
    let itemOwner = row.body.itemOwner
    if (itemOwner !== undefined) {
      const { itemOwner: extracted, ...wireBody } = row.body
      itemOwner = extracted
      body = wireBody
    }
    published.push({
      messageId: row.messageId,
      position: row.position,
      body,
      state: row.state,
      ...(itemOwner ? { itemOwner } : {}),
      ...(held ? { paused: true as const } : {}),
      // Unknown stored reasons remain plain holds.
      ...(held && isPublishedPausedReason(row.holdReason) ? { pausedReason: row.holdReason } : {}),
      ...(row.state === 'returned' ? { returnedReason: row.returnedReason } : {}),
      ...(row.state === 'returned' && row.returnedRejection
        ? { returnedRejection: row.returnedRejection }
        : {}),
      ...(steers ? { steers: true as const } : {}),
      ...(publishTargetAgent && row.targetSelection
        ? { targetAgent: row.targetSelection.agent }
        : {})
    })
  }
  return published
}

function isPublishedPausedReason(
  reason: string | null
): reason is AgentSessionQueuedMessagePausedReason {
  return reason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
}

type ListMemo = {
  key: string
  floor: string
  serialized: string
  list: AgentSessionQueuedMessage[]
  rows: QueuedMessageRow[]
  pauses: DerivedQueuePause[]
}
/** Stable identity avoids repeated serialization on token frames. */
const listMemos = new WeakMap<AgentSessionJournal, ListMemo>()
const publications = new WeakMap<AgentSessionJournal, QueuePublication>()
export { queueBatchSourceList }
/** The last pick-applies answer the gate gave per journal: bot chats switch before global release,
 *  so the published list is first built the way this chat last read it. */
const picksApplyByJournal = new WeakMap<AgentSessionJournal, boolean>()

async function publishedQueueRows(
  journal: AgentSessionJournal,
  picksApply: boolean
): Promise<ListMemo> {
  const key = `${journal.queuedMessages.revision()}:${Number(picksApply)}`
  const floor = JSON.stringify(journal.reopenFloor())
  const memo = listMemos.get(journal)
  if (memo && memo.key === key && memo.floor === floor) {
    return memo
  }
  const rows = await journal.queuedMessages.list()
  const pauses = await structuredQueuePauses(journal)
  const list = computePublishedQueuedMessages(rows, picksApply)
  if (list.length >= 2) {
    list[0]!.batchRevision = queueBatchRevision(journal.physicalCursor().epoch, rows, pauses)
  }
  const serialized = JSON.stringify(list)
  const next = {
    key,
    floor,
    serialized,
    list: memo?.serialized === serialized ? memo.list : list,
    rows,
    pauses
  }
  listMemos.set(journal, next)
  return next
}

/** `inLane`: the caller already holds the chat's command lane, which is not reentrant. Null when
 *  live authority moved during the read. */
export async function readQueuePublication(
  journal: AgentSessionJournal,
  gate: QueueSendGate,
  inLane = false
): Promise<QueuePublication | null> {
  const read = async () => {
    let memo = await publishedQueueRows(journal, picksApplyByJournal.get(journal) ?? false)
    const { rows: cardRows, pauses } = memo
    const personal = { queue: { cards: new Map(cardRows.map((row) => [row.messageId, row])) } }
    const resumable = visibleResumableQueuePause(pauses, cardRows)
    // The input order indexes pending sends, so a held queue never rescans history.
    const input = await gate(journal, cardRows)
    if (!input) {
      return null
    }
    if (input.picksApply !== (picksApplyByJournal.get(journal) ?? false)) {
      picksApplyByJournal.set(journal, input.picksApply)
      memo = await publishedQueueRows(journal, input.picksApply)
    }
    const { state } = input
    const sending = state.owedSendingSubmissions
    const pause =
      resumable &&
      !queuePauseLiftOnItsWay(
        resumable,
        sending,
        // Only the person's send lifts a Stop or restart hold; pending mail cannot hide the bar.
        (submission) =>
          resumable.reason === 'failed' || journalSubmissionIsPersonal(personal, submission)
      )
        ? resumable
        : null
    const working = input.work.activeTurnId() !== null || state.owedEnteredSubmissions.length > 0
    const queuePause =
      pause && pause.reason !== 'cleared' && (pause.reason !== 'failed' || !working)
        ? { reason: pause.reason }
        : null
    const nextQueuedMessageId = input.selected?.messageId ?? null
    const record = input.record
    const batchBlock = !record
      ? 'unavailable'
      : isBotGroupMemberSession(record.sessionId)
        ? 'separate'
        : journal.queuedMessages.editLeases.hasActiveLease()
          ? 'editing'
          : undefined
    const queuedMessages = publishBatchBlock(
      memo,
      resumable !== null,
      record,
      batchBlock,
      input.picksApply
    )
    const previous = publications.get(journal)
    if (
      previous &&
      previous.queuedMessages === queuedMessages &&
      (previous.queuePause === null) === (queuePause === null) &&
      previous.queuePause?.reason === queuePause?.reason &&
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
  inLane = false
): Promise<QueuePublication | null | undefined> {
  try {
    return journal ? await readQueuePublication(journal, gate, inLane) : undefined
  } catch {
    return undefined
  }
}
