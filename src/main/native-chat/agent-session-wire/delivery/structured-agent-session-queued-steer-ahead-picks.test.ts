// Which earlier cards a Send now hands over first, with the real steer gate and agent pick: only the
// person's steers the running turn can take, in queue order. Mail and steers choosing other Codex
// settings stay queued, and neither holds up the card the person pressed.
import { describe, expect, it } from 'vitest'
import {
  QueuedMessageNotOwedError,
  type QueuedMessageOwed
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { DerivedQueuePause } from '../../agent-session-journal/queued-messages/queued-message-pause'
import {
  assertQueuedCardSendable,
  handOverQueuedCard,
  handOverSteersAheadOfSend
} from './structured-agent-session-queued-steer-ahead'

const MAIL_FROM = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}

/** The running Codex turn's settings, as the provider reports them. */
const TURN = { model: 'gpt-turn' }

function card(
  messageId: string,
  position: number,
  extra: {
    mail?: true
    options?: Record<string, string>
    /** The journal sequence it was queued at. */
    queuedAt?: number
    /** Absent, as on a card queued by an older Orca. */
    unattended?: boolean | 'absent'
    targetSelection?: { agent: string; options?: Record<string, string> }
  } = {}
): QueuedMessageRow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only these fields
  return {
    messageId,
    position,
    state: 'waiting',
    holdReason: null,
    deliveryMode: 'steer',
    ...(extra.unattended === 'absent' ? {} : { unattended: extra.unattended ?? false }),
    queuedAt: extra.queuedAt === undefined ? null : { epoch: 'e1', sequence: extra.queuedAt },
    fingerprint: `fp-${messageId}`,
    ...(extra.options ? { options: extra.options } : {}),
    ...(extra.targetSelection ? { targetSelection: extra.targetSelection } : {}),
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }],
      ...(extra.mail ? { from: MAIL_FROM } : {})
    }
  } as unknown as QueuedMessageRow
}

function makeRig(
  rows: QueuedMessageRow[],
  setup: {
    pauses?: DerivedQueuePause[]
    picksApply?: boolean
    /** No turn running yet: the options of each send still opening one. */
    opening?: Record<string, string>[]
  } = {}
) {
  const cards = new Map(rows.map((row) => [row.messageId, row]))
  const handedOver: string[] = []
  /** What each hand-off wrote, by card. */
  const written = new Map<string, Record<string, unknown>>()
  const owed = new Map<string, QueuedMessageOwed>()
  const journal = {
    queuedMessages: {
      get: (id: string) => cards.get(id),
      list: async () => [...cards.values()],
      pauses: async () => setup.pauses ?? [],
      editHeld: async () => false,
      withdraw: async (ids: string[]) => {
        ids.forEach((id) => cards.set(id, { ...cards.get(id)!, state: 'withdrawn' }))
        return ids
      }
    },
    // As the journal does: the owed check is asked at the write, and a refusal writes nothing.
    appendSubmission: async (
      input: { clientMessageId: string },
      consume: { messageId: string; owed?: () => QueuedMessageOwed }
    ) => {
      const answer = consume.owed?.()
      if (answer === 'stale' || answer === 'unavailable') {
        throw new QueuedMessageNotOwedError(consume.messageId, answer)
      }
      handedOver.push(consume.messageId)
      written.set(consume.messageId, input)
      cards.set(consume.messageId, { ...cards.get(consume.messageId)!, state: 'dispatched' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only these
  const context = {
    sessions: new Map([['s1', { child: { phase: 'ready', fence: 1, generation: 1 } }]]),
    readStopping: async () => false,
    deps: {
      adapter: {
        // A turn still opening has no settings to read yet.
        captureMessageSteeringInputs: () =>
          setup.opening
            ? { kind: 'codex-unavailable' }
            : { kind: 'codex', compiler: { active: TURN, activeInput: TURN, defaults: TURN } }
      },
      isProviderSwitchReleased: () => setup.picksApply ?? false,
      queuedAgentMessageOwed: (_session: string, from: { orchestration?: { mailbox?: string } }) =>
        owed.get(from.orchestration?.mailbox ?? '') ?? 'owed'
    }
  } as unknown as Parameters<typeof handOverSteersAheadOfSend>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above
  const ctx = { sessionId: 's1', journal, fence: 1 } as unknown as Parameters<
    typeof handOverSteersAheadOfSend
  >[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Codex chat
  const record = { sessionId: 's1', provider: 'codex' } as unknown as Parameters<
    typeof handOverSteersAheadOfSend
  >[2]
  const opening = (setup.opening ?? []).map((options) => ({ fence: 1, options }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a running or opening turn
  const work = {
    activeTurnId: () => (setup.opening ? null : 'turn-1'),
    activeTurn: () => null,
    queueState: () => ({ owedEnteredSubmissions: opening, owedSendingSubmissions: opening })
  } as unknown as Parameters<typeof handOverSteersAheadOfSend>[3]
  /** The Send now's order of steps, as sendQueuedStructuredAgentMessage runs them. */
  const sendNow = async (pressed: QueuedMessageRow) => {
    await assertQueuedCardSendable(context, ctx, pressed, 'waiting', false)
    await handOverSteersAheadOfSend(context, ctx, record, work, pressed)
    await handOverQueuedCard(context, ctx, pressed, 'waiting', 'op-1', {})
  }
  const state = (id: string) => cards.get(id)?.state
  return { cards, handedOver, written, owed, sendNow, state }
}

it('leaves a Codex steer choosing other settings than the turn queued and sends the pressed card', async () => {
  const rig = makeRig([card('other', 1, { options: { model: 'gpt-other' } }), card('pressed', 2)])
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['pressed'])
  expect(rig.state('other')).toBe('waiting')
})

it('leaves mail ahead queued and sends the pressed card even when that mail is unavailable', async () => {
  const rig = makeRig([card('mail', 1, { mail: true }), card('pressed', 2)])
  rig.owed.set('term_sender', 'unavailable')
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['pressed'])
  expect(rig.state('mail')).toBe('waiting')
})

it("hands the person's earlier steers over first, in queue order, and then the pressed card", async () => {
  const rig = makeRig([
    card('pressed', 4),
    card('second', 2, { options: TURN }),
    card('mail', 3, { mail: true }),
    card('first', 1)
  ])
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['first', 'second', 'pressed'])
  expect(rig.state('mail')).toBe('waiting')
})

it('leaves a steer queued before a Stop held and hands over one sent after it first', async () => {
  const stop: DerivedQueuePause = { reason: 'stopped', since: { epoch: 'e1', sequence: 10 } }
  const rig = makeRig(
    [
      card('before-stop', 1, { queuedAt: 5 }),
      card('after-stop', 2, { queuedAt: 12 }),
      card('pressed', 3, { queuedAt: 13 })
    ],
    { pauses: [stop] }
  )
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['after-stop', 'pressed'])
  expect(rig.state('before-stop')).toBe('waiting')
})

it("hands over a person's steer queued by an older Orca, and leaves an unattended one queued", async () => {
  const rig = makeRig([
    card('older', 1, { unattended: 'absent' }),
    card('unattended', 2, { unattended: true }),
    card('pressed', 3)
  ])
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['older', 'pressed'])
  expect(rig.state('unattended')).toBe('waiting')
})

it('leaves a steer that picks another agent queued and sends the pressed card', async () => {
  const rig = makeRig(
    [card('picks-claude', 1, { targetSelection: { agent: 'claude' } }), card('pressed', 2)],
    { picksApply: true }
  )
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['pressed'])
  expect(rig.state('picks-claude')).toBe('waiting')
})

it.each([
  ['picks apply', true, { options: TURN, targetSelection: { agent: 'codex', options: TURN } }],
  ['picks are off', false, { options: TURN }]
] as const)(
  'hands a steer over ahead with its own options and pick when %s',
  async (_n, picksApply, expected) => {
    const rig = makeRig(
      [
        card('own', 1, { options: TURN, targetSelection: { agent: 'codex', options: TURN } }),
        card('pressed', 2)
      ],
      { picksApply }
    )
    await rig.sendNow(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(['own', 'pressed'])
    const { options, targetSelection } = rig.written.get('own')!
    expect({ options, ...(targetSelection ? { targetSelection } : {}) }).toEqual(expected)
  }
)

// As the drain does, a steer it would wait on holds back the ones behind it; the pressed card goes.
it.each([
  ['chooses other Codex settings than the turn', { options: { model: 'gpt-other' } }, false],
  ['picks another agent', { targetSelection: { agent: 'claude' } }, true]
] as const)('hands no steer over from behind one that %s', async (_n, extra, picksApply) => {
  const rig = makeRig(
    [card('first', 1), card('waits', 2, extra), card('after', 3), card('pressed', 4)],
    { picksApply }
  )
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['first', 'pressed'])
  expect([rig.state('waits'), rig.state('after')]).toEqual(['waiting', 'waiting'])
})

it('still passes a steer a Stop holds and hands over the one behind it', async () => {
  const stop: DerivedQueuePause = { reason: 'stopped', since: { epoch: 'e1', sequence: 10 } }
  const rig = makeRig(
    [
      card('held', 1, { queuedAt: 5, options: { model: 'gpt-other' } }),
      card('after', 2, { queuedAt: 12 }),
      card('pressed', 3, { queuedAt: 13 })
    ],
    { pauses: [stop] }
  )
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['after', 'pressed'])
})

describe('a Codex turn still opening', () => {
  it('hands over a steer choosing the opening send’s settings first', async () => {
    const rig = makeRig([card('same', 1, { options: TURN }), card('pressed', 2)], {
      opening: [TURN]
    })
    await rig.sendNow(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(['same', 'pressed'])
  })

  it('leaves a steer choosing other settings queued, and the ones behind it', async () => {
    const rig = makeRig(
      [
        card('other', 1, { options: { model: 'gpt-other' } }),
        card('same', 2, { options: TURN }),
        card('pressed', 3)
      ],
      { opening: [TURN] }
    )
    await rig.sendNow(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(['pressed'])
    expect([rig.state('other'), rig.state('same')]).toEqual(['waiting', 'waiting'])
  })
})
