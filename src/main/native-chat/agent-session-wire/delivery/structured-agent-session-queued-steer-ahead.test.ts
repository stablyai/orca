// A Send now hands over the person's earlier steers first. A pressed card that would be refused
// hands none of them over, and one steer its guard refuses stays queued without holding up the rest.
import { beforeEach, expect, it, vi } from 'vitest'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError,
  type QueuedMessageOwed
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import {
  assertQueuedCardSendable,
  handOverQueuedCard,
  handOverSteersAheadOfSend
} from './structured-agent-session-queued-steer-ahead'

vi.mock('./structured-agent-session-queued-gate', () => ({
  canSteerStructuredQueuedMessage: () => true
}))
vi.mock('./structured-agent-session-queued-send-pick', () => ({
  queuedCardPicksOtherAgent: () => false,
  queuedSendOptions: () => undefined
}))

const MAIL_FROM = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}

function card(messageId: string, position: number, mail = false): QueuedMessageRow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only these fields
  return {
    messageId,
    position,
    state: 'waiting',
    holdReason: null,
    deliveryMode: 'steer',
    unattended: false,
    fingerprint: `fp-${messageId}`,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }],
      ...(mail ? { from: MAIL_FROM } : {})
    }
  } as unknown as QueuedMessageRow
}

type Rig = ReturnType<typeof makeRig>
let rig: Rig

function makeRig(rows: QueuedMessageRow[]) {
  const cards = new Map(rows.map((row) => [row.messageId, row]))
  const handedOver: string[] = []
  const guard = new Map<string, () => never>()
  /** Each card the guard was asked about, and whether it was asked quietly. */
  const asked: [string, boolean][] = []
  const owed = new Map<string, QueuedMessageOwed>()
  const journal = {
    queuedMessages: {
      get: (id: string) => cards.get(id),
      list: async () => [...cards.values()],
      pauses: async () => [],
      editHeld: async () => false,
      withdraw: async (ids: string[]) => {
        ids.forEach((id) => cards.set(id, { ...cards.get(id)!, state: 'withdrawn' }))
        return ids
      }
    },
    // As the journal does: the owed check is asked at the write, and a refusal writes nothing.
    appendSubmission: async (
      _input: { clientMessageId: string },
      consume: { messageId: string; owed?: () => QueuedMessageOwed }
    ) => {
      const answer = consume.owed?.()
      if (answer === 'stale' || answer === 'unavailable') {
        throw new QueuedMessageNotOwedError(consume.messageId, answer)
      }
      handedOver.push(consume.messageId)
      cards.set(consume.messageId, { ...cards.get(consume.messageId)!, state: 'dispatched' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only these
  const context = {
    sessions: new Map(),
    readStopping: async () => null,
    deps: {
      adapter: {},
      isProviderSwitchReleased: () => false,
      assertQueuedMessageAllowed: (_session: string, id: string, quiet?: true) => {
        asked.push([id, quiet === true])
        guard.get(id)?.()
      },
      queuedAgentMessageOwed: (_session: string, from: { orchestration?: { mailbox?: string } }) =>
        owed.get(from.orchestration?.mailbox ?? '') ?? 'owed'
    }
  } as unknown as Parameters<typeof handOverSteersAheadOfSend>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above
  const ctx = { sessionId: 's1', journal, fence: 1 } as unknown as Parameters<
    typeof handOverSteersAheadOfSend
  >[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a running turn
  const work = { activeTurnId: () => 'turn-1' } as unknown as Parameters<
    typeof handOverSteersAheadOfSend
  >[3]
  /** The Send now's order of steps, as sendQueuedStructuredAgentMessage runs them. */
  const sendNow = async (pressed: QueuedMessageRow) => {
    await assertQueuedCardSendable(context, ctx, pressed, 'waiting')
    await handOverSteersAheadOfSend(context, ctx, null, work, pressed)
    await handOverQueuedCard(context, ctx, pressed, 'waiting', 'op-1', {})
  }
  const state = (id: string) => cards.get(id)?.state
  return { cards, handedOver, guard, asked, owed, sendNow, state, context, ctx, work }
}

beforeEach(() => {
  rig = makeRig([card('first', 1), card('second', 2), card('pressed', 3, true)])
})

it('hands the earlier steers over first and then the pressed card', async () => {
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['first', 'second', 'pressed'])
})

it.each(['stale', 'unavailable'] as const)(
  'hands no steer over when the pressed mail is %s',
  async (answer) => {
    rig.owed.set('term_sender', answer)
    await expect(rig.sendNow(rig.cards.get('pressed')!)).rejects.toBeInstanceOf(
      QueuedMessageNotOwedError
    )
    expect(rig.handedOver).toEqual([])
    expect([rig.state('first'), rig.state('second')]).toEqual(['waiting', 'waiting'])
  }
)

it('hands no steer over when the pressed card changed', async () => {
  const pressed = rig.cards.get('pressed')!
  rig.cards.set('pressed', { ...pressed, fingerprint: 'fp-edited' })
  await expect(rig.sendNow(pressed)).rejects.toBeInstanceOf(QueuedMessageNotConsumableError)
  expect(rig.handedOver).toEqual([])
  expect([rig.state('first'), rig.state('second')]).toEqual(['waiting', 'waiting'])
})

it.each([
  ['a bot failure', () => new BotFailureError('groupTurnInactive')],
  ['an unavailable guard', () => new QueuedMessageAdmissionUnavailableError(new Error('down'))]
])('hands no steer over when the pressed card meets %s', async (_name, make) => {
  const refusal = make()
  rig.guard.set('pressed', () => {
    throw refusal
  })
  await expect(rig.sendNow(rig.cards.get('pressed')!)).rejects.toBe(refusal)
  expect(rig.handedOver).toEqual([])
  expect([rig.state('first'), rig.state('second')]).toEqual(['waiting', 'waiting'])
})

it.each([
  ['a bot failure', () => new BotFailureError('groupTurnInactive')],
  ['an unavailable guard', () => new QueuedMessageAdmissionUnavailableError(new Error('down'))]
])(
  'leaves a steer queued when its guard throws %s and still sends the pressed card',
  async (_n, make) => {
    rig = makeRig([card('first', 1), card('refused', 2), card('third', 3), card('pressed', 4)])
    rig.guard.set('refused', () => {
      throw make()
    })
    await rig.sendNow(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(['first', 'third', 'pressed'])
    expect(rig.state('refused')).toBe('waiting')
  }
)

it('still throws any other error from a steer ahead', async () => {
  const broken = new Error('disk full')
  rig.guard.set('second', () => {
    throw broken
  })
  await expect(rig.sendNow(rig.cards.get('pressed')!)).rejects.toBe(broken)
  expect(rig.state('pressed')).toBe('waiting')
})

it('asks the guard about steers ahead quietly and about the pressed card as the drain does', async () => {
  rig = makeRig([card('refused', 1), card('pressed', 2)])
  rig.guard.set('refused', () => {
    throw new BotFailureError('groupTurnInactive')
  })
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['pressed'])
  expect(rig.state('refused')).toBe('waiting')
  // The pressed card is asked before any steer goes, and again at its own hand-off.
  expect(rig.asked).toEqual([
    ['pressed', false],
    ['refused', true],
    ['pressed', false]
  ])
})

it('counts the steers it handed over ahead of the pressed card', async () => {
  rig = makeRig([card('first', 1), card('refused', 2), card('third', 3), card('pressed', 4)])
  rig.guard.set('refused', () => {
    throw new BotFailureError('groupTurnInactive')
  })
  const pressed = rig.cards.get('pressed')!
  expect(await handOverSteersAheadOfSend(rig.context, rig.ctx, null, rig.work, pressed)).toBe(2)
})
