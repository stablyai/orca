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
import { visibleResumableQueuePause } from '../../agent-session-journal/queued-messages/queued-message-pause-visible'
import { queueBatchRevision } from '../../agent-session-journal/queued-messages/queue-batch-revision'
import { activeUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-disposition'
import {
  type StructuredQueueGateInput,
  queuePauseUsageLimitCut,
  visibleQueuePauseOverUsageLimit
} from './structured-agent-session-queued-gate'
import type { StructuredAgentSessionCurrentWorkHost } from '../observations/structured-agent-session-host-current-work'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { journalSubmissionIsPersonal } from '../../agent-session-journal/submissions/journal-submission-fold'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/current-work/journal-sql-work-answer'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  markLimitHeld,
  queueBatchCompatibility
} from '#shared/agent-session/view/structured-agent-session-queue-batch'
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

export function structuredQueueSendGate(
  host: StructuredAgentSessionCurrentWorkHost & {
    store: Pick<AgentSessionRecordStore, 'getRecord'>
  },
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
    return {
      record: host.store.getRecord(sessionId),
      authority: captureHostStructuredAgentSessionWork(host, sessionId, journal),
      work,
      state: work.queueState(),
      selected: answer.queue.card
    }
  }
}

/** Conversion holds are separate from queue pauses, which may cover only older cards. */
function computePublishedQueuedMessages(
  rows: readonly QueuedMessageRow[],
  pauses: readonly DerivedQueuePause[],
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
      ...(publishTargetAgent && row.targetSelection
        ? { targetAgent: row.targetSelection.agent }
        : {})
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

async function publishedQueueRows(journal: AgentSessionJournal): Promise<ListMemo> {
  const picksApply = isAgentSessionProviderSwitchReleased()
  const queue = journal.queuedMessages
  const key = `${queue.revision()}:${Number(picksApply)}:${queue.releasedMailTurn ?? ''}`
  const floor = JSON.stringify(journal.reopenFloor())
  const memo = listMemos.get(journal)
  if (memo && memo.key === key && memo.floor === floor) {
    return memo
  }
  // Both reads capture queue facts synchronously with the memo key.
  const [rows, pauses] = await Promise.all([queue.list(), queue.pauses()])
  const list = computePublishedQueuedMessages(rows, pauses, picksApply)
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
  inLane = false
): Promise<QueuePublication | null> {
  const read = async () => {
    const memo = await publishedQueueRows(journal)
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
    const holding = pauses.length > 0 ? visibleResumableQueuePause(pauses, cardRows) : null
    const resumable = activeUsageLimitCut(record, limitCut)
      ? visibleQueuePauseOverUsageLimit(limitCut, pauses, cardRows, record)
      : holding
    const working = input.work.activeTurnId() !== null || state.owedEnteredSubmissions.length > 0
    // Only the person's send lifts a Stop or restart hold; pending mail cannot hide the bar.
    const lifting = (pause: DerivedQueuePause) =>
      (pause.reason === 'failed' && working) ||
      queuePauseLiftOnItsWay(pause, state.owedSendingSubmissions, (sent) => {
        return pause.reason === 'failed' || journalSubmissionIsPersonal(personal, sent)
      })
    const shown = (pause: DerivedQueuePause | null) =>
      pause && pause.reason !== 'cleared' && !lifting(pause) ? { reason: pause.reason } : null
    const queuePause = shown(resumable)
    // Cards follow the whole pause, the limit's own included; only the bar leaves the limit out.
    const held = !queuePause && shown(holding) ? { ...memo, list: markLimitHeld(memo.list) } : memo
    const nextQueuedMessageId = input.selected?.messageId ?? null
    const batchBlock = !record
      ? 'unavailable'
      : isBotGroupMemberSession(record.sessionId)
        ? 'separate'
        : journal.queuedMessages.editLeases.hasActiveLease()
          ? 'editing'
          : undefined
    const queuedMessages = publishBatchBlock(held, holding !== null, record, batchBlock)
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
  inLane = false
): Promise<QueuePublication | null | undefined> {
  try {
    return journal ? await readQueuePublication(journal, gate, inLane) : undefined
  } catch {
    return undefined
  }
}
