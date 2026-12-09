import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueueBatchBlock,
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
import { structuredQueuePauses } from './structured-agent-session-queued-pause'
import type { StructuredQueueGateInput } from './structured-agent-session-queued-gate'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { journalSubmissionIsPersonal } from '../../agent-session-journal/submissions/journal-submission-fold'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/journal-sql-work-answer'
import { isProviderSwitchAllowedForRecord } from '../operations/structured-agent-session-direct-switch'
import { queueBatchCompatibility } from '../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { queuedMessageShowsAsCard } from '../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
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
const batchSourceLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

export const queueBatchSourceList = (cards: AgentSessionQueuedMessage[]) =>
  batchSourceLists.get(cards) ?? cards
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
  currentBlock: AgentSessionQueueBatchBlock | undefined,
  picksApply: boolean
): AgentSessionQueuedMessage[] {
  const first = list[0]
  if (!first?.batchRevision) {
    return list
  }
  const key = `${Number(paused)}:${record?.provider ?? ''}:${Number(picksApply)}:${record?.providerSwitchedAtFence ?? ''}`
  const prior = batchMemos.get(list)
  const same = prior?.key === key
  let compatibility = prior?.compatibility
  if (!same) {
    const shown = new Set(
      list
        .filter((c) => queuedMessageShowsAsCard(c, paused) && !queuedMessageIsWaitingAgentMail(c))
        .map((c) => c.messageId)
    )
    compatibility = queueBatchCompatibility(
      rows.filter((r) => shown.has(r.messageId)),
      record?.provider,
      picksApply,
      record?.providerSwitchedAtFence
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

async function publishedQueueRows(journal: AgentSessionJournal): Promise<ListMemo> {
  const picksApply = isAgentSessionProviderSwitchReleased()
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
    const memo = await publishedQueueRows(journal)
    const { rows: cardRows, pauses } = memo
    const personal = { queue: { cards: new Map(cardRows.map((row) => [row.messageId, row])) } }
    const resumable = visibleResumableQueuePause(pauses, cardRows)
    // The input order indexes pending sends, so a held queue never rescans history.
    const input = await gate(journal, cardRows)
    if (!input) {
      return null
    }
    const { state } = input
    const sending = state.owedSendingSubmissions
    const pause =
      resumable &&
      !queuePauseLiftOnItsWay(
        resumable,
        sending,
        (s) => resumable.reason !== 'stopped' || journalSubmissionIsPersonal(personal, s)
      )
        ? resumable
        : null
    const working = input.work.activeTurnId() !== null || state.owedEnteredSubmissions.length > 0
    const queuePause =
      pause?.reason === 'stopped' || (pause?.reason === 'failed' && !working)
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
