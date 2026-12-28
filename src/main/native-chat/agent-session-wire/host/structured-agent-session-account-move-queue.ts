import type { StructuredAgentSessionHost as Host } from './structured-agent-session-host'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import type { AccountMove, Result } from './structured-agent-session-account-move-transition'
import { isDeepStrictEqual as same } from 'node:util'
import type { AgentSessionJournal as Journal } from '../../agent-session-journal/store/journal-store'
import {
  liftStructuredQueueRestartHold,
  markStructuredQueueReopen
} from '../delivery/structured-agent-session-queued-pause'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'

export async function withdrawMoveCard(journal: Journal, id: string) {
  const queue = journal.queuedMessages
  return (await queue.get(id))?.state === 'waiting' && (await queue.withdraw([id])).length === 1
}

export type MoveTurn = {
  itemId: string
  turnId: string
  userItemId: string
  promptIds: string[]
  promptRevisions: Map<string, number>
}

export function movePrompts(work: NonNullable<Awaited<ReturnType<Host['currentWork']>>>) {
  const promptRevisions = new Map<string, number>()
  for (const item of work.actionablePrompts()) {
    if (
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === work.activeTurn()?.item.itemId
    ) {
      promptRevisions.set(item.itemId, item.revision)
    }
  }
  return { promptIds: work.actionablePromptIds(), promptRevisions }
}

export async function moveTurnState(journal: Journal, turn: MoveTurn, fence: number) {
  const snapshot = await journal.reads.generation({ itemIds: [turn.itemId] })
  const item = snapshot.items.find((i) => i.itemId === turn.itemId)
  const body = readAgentJournalTurn(item?.body)
  if (
    !item ||
    !isRootAgentJournalItem(item) ||
    !body ||
    body.turnId !== turn.turnId ||
    body.userItemId !== turn.userItemId ||
    new Map(snapshot.itemFences).get(turn.itemId) !== fence ||
    (await journal.reads.input({ kind: 'newest-turn' })).turn?.turnId !== turn.turnId ||
    (await journal.stopMarks.personStopDecides(turn.turnId))
  ) {
    return
  }
  return body.outcome ?? body.state
}

export function containsCards(
  ids: readonly string[] | undefined,
  required: readonly string[] | undefined
) {
  const members = new Set(ids)
  return !!required?.every((id) => members.has(id))
}

async function readQueue(journal: Journal) {
  const queue = journal.queuedMessages
  return {
    epoch: journal.cursor().epoch,
    cards: await queue.list(),
    count: (await journal.reads.input({ kind: 'input-count' })).count,
    pending: (await journal.reads.input({ kind: 'unsettled-submissions' })).submissions.some(
      (send) => !send.recovered
    ),
    pauses: await queue.pauses(),
    floor: journal.reopenFloor()
  }
}

export async function captureMoveQueue(journal: Journal) {
  return { stop: journal.stopMarks.revision(), ...(await readQueue(journal)) }
}

type Snapshot = Awaited<ReturnType<typeof readQueue>>
function moveQueue(journal: Journal, before: Snapshot) {
  const queue = journal.queuedMessages
  const ids = before.cards
    .filter((c) => c.state === 'waiting' && c.holdReason === null)
    .map((c) => c.messageId)
  let attempted = false
  let expected = before
  const unchanged = async (allowQueued = false) => {
    const now = await readQueue(journal)
    if (allowQueued) {
      now.cards = now.cards.slice(0, expected.cards.length)
    }
    return same(now, expected)
  }
  return {
    unchanged,
    async hold(fence: number) {
      if (!ids.length) {
        return true
      }
      attempted = true
      await journal.markQueueReopen(fence, 'restart')
      expected = await readQueue(journal)
      const [pause] = expected.pauses
      return (
        same({ ...expected, pauses: before.pauses, floor: before.floor }, before) &&
        expected.pauses.length === 1 &&
        pause.reason === 'restarted' &&
        pause.since?.epoch === before.epoch &&
        containsCards(pause.messageIds, ids)
      )
    },
    async rollback(fence: number) {
      if (attempted && journal.cursor().epoch === before.epoch) {
        await liftStructuredQueueRestartHold(journal, fence)
      }
    },
    async afterAdmission(fence: number) {
      // A late acceptance lifts mail up to the submission sequence. Keep the whole group beyond it.
      if (attempted) {
        journal.retainRestartHold()
        await journal.markQueueReopen(fence, 'restart')
        expected.pauses = await queue.pauses()
      }
    },
    async release(fence: number, current: () => boolean) {
      if (expected === before || journal.cursor().epoch !== before.epoch) {
        return
      }
      const pauses = await queue.pauses()
      if (
        pauses.length === 1 &&
        pauses[0].reason === 'restarted' &&
        same(pauses[0].since, expected.pauses[0].since) &&
        same(journal.reopenFloor(), expected.floor) &&
        containsCards(expected.pauses[0].messageIds, pauses[0].messageIds) &&
        current()
      ) {
        await liftStructuredQueueRestartHold(journal, fence)
      }
    }
  }
}

export async function checkMoveWork(
  host: Host,
  journal: Journal,
  input: AccountMove
): Promise<Result | ReturnType<typeof moveQueue>> {
  const { record, turn } = input
  const work = await host.currentWork(record.sessionId)
  if (
    !input.queue ||
    !work ||
    !same(work.actionablePromptIds(), turn?.promptIds ?? []) ||
    (turn && !same(movePrompts(work).promptRevisions, turn.promptRevisions)) ||
    work.working() !== !!turn ||
    work.activeTurn()?.item.itemId !== turn?.itemId ||
    (await journal.stopMarks.personStopDecides(turn?.turnId ?? null))
  ) {
    return { outcome: 'refused', reason: 'work-changed' }
  }
  const { stop: _stop, ...before } = input.queue
  const queue = moveQueue(journal, before)
  if (!(await queue.unchanged())) {
    return { outcome: 'superseded' }
  }
  if (before.pending) {
    return { outcome: 'refused', reason: 'send-in-progress' }
  }
  if (before.pauses.length || before.floor) {
    return { outcome: 'refused', reason: 'queue-paused' }
  }
  if (turn && (await moveTurnState(journal, turn, record.lease.runtimeFence)) !== 'running') {
    return { outcome: 'superseded' }
  }
  return queue
}

export async function preserveMoveQueue(
  host: Host,
  id: string,
  session: StructuredAgentSessionHostSession,
  queued: boolean
) {
  if (queued || session.journal.reopenFloor()) {
    try {
      await markStructuredQueueReopen(
        id,
        session.journal,
        host.deps.store.getConversation(id)?.currentFence ?? 0,
        host.deps.logger,
        'restart'
      )
    } catch (error) {
      host.deps.logger.warn('reading the queue fence failed', {
        scope: 'account-move',
        sessionId: id,
        error
      })
    }
  }
}
