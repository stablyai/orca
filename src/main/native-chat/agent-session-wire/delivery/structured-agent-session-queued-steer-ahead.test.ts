// A Send now hands over the person's earlier steers first. A pressed card that would be refused
// hands none of them over, and one steer its guard refuses stays queued without holding up the rest.
// A turn still opening takes them too, a steer being edited stops them, and a refusal of the
// pressed card afterwards says they went and why this one did not.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError,
  type QueuedMessageOwed
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import { BotFailureError, botFailureEnglish } from '../../../../shared/bots/bot-failure-copy'
import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionRefusalFailure } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import { agentSessionWriteNoticeParts } from '../../../../shared/agent-session/failures/agent-session-refusal-notice'
import {
  assertQueuedCardSendable,
  handOverQueuedCard,
  handOverSteersAheadOfSend,
  queuedCardRefusalAnswer
} from './structured-agent-session-queued-steer-ahead'

vi.mock('./structured-agent-session-queued-gate', () => ({
  canSteerStructuredQueuedMessage: () => true
}))
vi.mock('./structured-agent-session-queued-send-pick', async (load) => ({
  ...(await load<Record<string, unknown>>()),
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

/** A turn running, or none yet while `entered` sends open one. */
function workOf(turn: string | null, entered = 0): unknown {
  return {
    activeTurnId: () => turn,
    queueState: () => ({ owedEnteredSubmissions: Array.from({ length: entered }, () => ({})) })
  }
}

function makeRig(rows: QueuedMessageRow[], setup: { work?: unknown } = {}) {
  const cards = new Map(rows.map((row) => [row.messageId, row]))
  const handedOver: string[] = []
  /** Each hand-off's submission id, by card. */
  const submitted = new Map<string, string>()
  /** Cards another device holds open for editing. */
  const editing = new Set<string>()
  const admitted = vi.fn()
  const warn = vi.fn()
  const wakeDelivery = vi.fn()
  const guard = new Map<string, () => never>()
  /** Each card the guard was asked about, and whether it was asked quietly. */
  const asked: [string, boolean][] = []
  const owed = new Map<string, QueuedMessageOwed>()
  /** A write that breaks, by card: before it is written, or after. */
  const breaks = new Map<string, 'before' | 'after'>()
  /** The submissions written, by id. */
  const written = new Set<string>()
  const journal = {
    reads: { submission: async (id: string) => (written.has(id) ? { id } : undefined) },
    queuedMessages: {
      get: (id: string) => cards.get(id),
      list: async () => [...cards.values()],
      pauses: async () => [],
      editHeld: async (id: string) => editing.has(id),
      withdraw: async (ids: string[]) => {
        if (breaks.has('withdraw')) {
          throw new Error('withdraw failed')
        }
        ids.forEach((id) => cards.set(id, { ...cards.get(id)!, state: 'withdrawn' }))
        return ids
      }
    },
    // As the journal does: the owed check is asked at the write, and a refusal writes nothing.
    appendSubmission: async (
      input: { clientMessageId: string; payloadFingerprint: string },
      consume: { messageId: string; owed?: () => QueuedMessageOwed }
    ) => {
      // A card edited since it was read is not consumed.
      if (cards.get(consume.messageId)?.fingerprint !== input.payloadFingerprint) {
        throw new QueuedMessageNotConsumableError(consume.messageId, 'waiting')
      }
      const answer = consume.owed?.()
      if (answer === 'stale' || answer === 'unavailable') {
        throw new QueuedMessageNotOwedError(consume.messageId, answer)
      }
      if (breaks.get(consume.messageId) === 'before') {
        throw new Error('disk full')
      }
      handedOver.push(consume.messageId)
      submitted.set(consume.messageId, input.clientMessageId)
      written.add(input.clientMessageId)
      cards.set(consume.messageId, { ...cards.get(consume.messageId)!, state: 'dispatched' })
      if (breaks.get(consume.messageId) === 'after') {
        throw new Error('lost the reply')
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hand-off reads only these
  const context = {
    sessions: new Map(),
    readStopping: async () => null,
    wakeDelivery,
    deps: {
      adapter: {},
      logger: { warn, error: vi.fn() },
      onMessageAdmitted: admitted,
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a running turn unless set
  const work = (setup.work ?? workOf('turn-1')) as Parameters<typeof handOverSteersAheadOfSend>[3]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice reads only these
  const record = { sessionId: 's1', location: { workspaceId: 'w1' } } as unknown as Parameters<
    typeof handOverSteersAheadOfSend
  >[2]
  /** The Send now's order of steps, as sendQueuedStructuredAgentMessage runs them. */
  const sendNow = async (pressed: QueuedMessageRow) => {
    await assertQueuedCardSendable(context, ctx, pressed, 'waiting', false)
    await handOverSteersAheadOfSend(context, ctx, null, work, pressed)
    await handOverQueuedCard(context, ctx, pressed, 'waiting', 'op-1', {})
  }
  /** The Send now with its answer, as sendQueuedStructuredAgentMessage gives it; `beforePressed`
   *  runs between the steers' hand-off and the pressed card's. */
  const sendNowAnswer = async (pressed: QueuedMessageRow, beforePressed = () => {}) => {
    let sentAhead = 0
    try {
      await assertQueuedCardSendable(context, ctx, pressed, 'waiting', false)
      sentAhead = await handOverSteersAheadOfSend(context, ctx, record, work, pressed)
      beforePressed()
      await handOverQueuedCard(context, ctx, pressed, 'waiting', 'op-1', {})
      return { ok: true as const }
    } catch (error) {
      const refused = await queuedCardRefusalAnswer(
        context,
        ctx,
        pressed.messageId,
        'op-1',
        error,
        sentAhead
      )
      if (refused) {
        return refused
      }
      throw error
    }
  }
  const state = (id: string) => cards.get(id)?.state
  return {
    cards,
    handedOver,
    guard,
    asked,
    owed,
    breaks,
    sendNow,
    sendNowAnswer,
    state,
    context,
    ctx,
    work,
    record,
    submitted,
    editing,
    admitted,
    warn,
    wakeDelivery
  }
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

// The drain holds a card its guard refuses and sends the ones behind it, but retries one its guard
// could not be asked about before any behind it.
it.each([
  ['a bot failure', () => new BotFailureError('groupTurnInactive'), ['first', 'third', 'pressed']],
  [
    'an unavailable guard',
    () => new QueuedMessageAdmissionUnavailableError(new Error('down')),
    ['first', 'pressed']
  ]
])(
  'leaves a steer queued when its guard throws %s and still sends the pressed card',
  async (_n, make, sent) => {
    rig = makeRig([card('first', 1), card('refused', 2), card('third', 3), card('pressed', 4)])
    rig.guard.set('refused', () => {
      throw make()
    })
    await rig.sendNow(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(sent)
    expect(rig.state('refused')).toBe('waiting')
  }
)

it('still throws any other error from a steer ahead when none went before it', async () => {
  const broken = new Error('disk full')
  rig.guard.set('first', () => {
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

it('hands the earlier steers over first while the turn is still opening', async () => {
  rig = makeRig([card('first', 1), card('second', 2), card('pressed', 3)], {
    work: workOf(null, 1)
  })
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['first', 'second', 'pressed'])
})

it('hands no steer over ahead of a card pressed in an idle chat', async () => {
  rig = makeRig([card('first', 1), card('pressed', 2)], { work: workOf(null) })
  const pressed = rig.cards.get('pressed')!
  expect(await handOverSteersAheadOfSend(rig.context, rig.ctx, null, rig.work, pressed)).toBe(0)
  expect(rig.handedOver).toEqual([])
})

it('stops at a steer being edited elsewhere and still sends the pressed card', async () => {
  rig = makeRig([card('first', 1), card('editing', 2), card('after', 3), card('pressed', 4)])
  rig.editing.add('editing')
  await rig.sendNow(rig.cards.get('pressed')!)
  expect(rig.handedOver).toEqual(['first', 'pressed'])
  expect([rig.state('editing'), rig.state('after')]).toEqual(['waiting', 'waiting'])
})

it('tells the host of each steer it hands over ahead, once, after it is written', async () => {
  rig = makeRig([card('first', 1), card('refused', 2), card('third', 3), card('pressed', 4)])
  rig.guard.set('refused', () => {
    throw new BotFailureError('groupTurnInactive')
  })
  await rig.sendNowAnswer(rig.cards.get('pressed')!)
  expect(rig.admitted.mock.calls.map(([message]) => message)).toEqual(
    ['first', 'third'].map((id) => ({
      sessionId: 's1',
      workspaceId: 'w1',
      clientMessageId: rig.submitted.get(id),
      body: rig.cards.get(id)!.body,
      joinsRunningTurn: true
    }))
  )
})

it('says the earlier steers went when a later one breaks, and logs what broke', async () => {
  const broken = new Error('disk full')
  rig.guard.set('second', () => {
    throw broken
  })
  const answer = await rig.sendNowAnswer(rig.cards.get('pressed')!)
  expect(answer).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'earlierQueuedMessagesSent' }
    }
  })
  expect(rig.handedOver).toEqual(['first'])
  expect([rig.state('second'), rig.state('pressed')]).toEqual(['waiting', 'waiting'])
  expect(rig.warn).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ error: broken })
  )
  expect(rig.admitted).toHaveBeenCalledTimes(1)
})

describe('a steer ahead that breaks', () => {
  it('counts it as gone when it was written before it broke, and holds the pressed card', async () => {
    rig.breaks.set('first', 'after')
    const answer = await rig.sendNowAnswer(rig.cards.get('pressed')!)
    expect(answer).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'earlierQueuedMessagesSent' }
      }
    })
    expect(rig.handedOver).toEqual(['first'])
    expect(rig.admitted.mock.calls.map(([message]) => message.clientMessageId)).toEqual([
      rig.submitted.get('first')
    ])
    expect([rig.state('second'), rig.state('pressed')]).toEqual(['waiting', 'waiting'])
    expect(rig.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ error: expect.objectContaining({ message: 'lost the reply' }) })
    )
  })

  it('still throws when it broke before it was written and none went before it', async () => {
    rig.breaks.set('first', 'before')
    await expect(rig.sendNowAnswer(rig.cards.get('pressed')!)).rejects.toThrow('disk full')
    expect(rig.handedOver).toEqual([])
    expect(rig.admitted).not.toHaveBeenCalled()
    expect(rig.state('pressed')).toBe('waiting')
  })

  // No commit listener runs for a write that broke after it committed, and the pressed card stays.
  it('wakes delivery once when it was written before it broke', async () => {
    rig.breaks.set('first', 'after')
    await rig.sendNowAnswer(rig.cards.get('pressed')!)
    expect(rig.wakeDelivery.mock.calls).toEqual([['s1']])
  })

  it('wakes no delivery when it broke before it was written', async () => {
    rig.breaks.set('first', 'before')
    await expect(rig.sendNowAnswer(rig.cards.get('pressed')!)).rejects.toThrow('disk full')
    expect(rig.wakeDelivery).not.toHaveBeenCalled()
  })
})

describe('a pressed card refused after the steers ahead of it went', () => {
  it.each([
    [
      'stale mail, which is removed',
      (r: Rig) => r.owed.set('term_sender', 'stale'),
      { queuedCardRefusal: 'continuationSuperseded' },
      ['earlierQueuedMessagesSent', 'queuedCardRemoved']
    ],
    [
      'mail that cannot be confirmed',
      (r: Rig) => r.owed.set('term_sender', 'unavailable'),
      { queuedCardRefusal: 'mailOwnerUnconfirmed' },
      ['earlierQueuedMessagesSent', 'mailOwnerUnconfirmed', 'tryAgain']
    ],
    [
      'an unavailable guard',
      (r: Rig) =>
        r.guard.set('pressed', () => {
          throw new QueuedMessageAdmissionUnavailableError(new Error('down'))
        }),
      { queuedCardRefusal: 'verificationUnavailable' },
      ['earlierQueuedMessagesSent', 'waitMoment', 'tryAgain']
    ],
    [
      "the bot group guard's refusal",
      (r: Rig) =>
        r.guard.set('pressed', () => {
          throw new BotFailureError('groupTurnInactive')
        }),
      { botFailure: { code: 'groupTurnInactive' } },
      [
        'earlierQueuedMessagesSent',
        {
          text: botFailureEnglish({ code: 'groupTurnInactive' }),
          botFailure: { code: 'groupTurnInactive' }
        }
      ]
    ],
    [
      'a card changed underneath the Send',
      (r: Rig) => {
        const pressed = r.cards.get('pressed')!
        r.cards.set('pressed', { ...pressed, fingerprint: 'fp-edited' })
      },
      { queuedCardRefusal: 'queuedCardChanged' },
      ['earlierQueuedMessagesSent', 'tryAgain']
    ]
  ] as const)('says they went and why this one did not: %s', async (_n, refuse, facts, parts) => {
    const answer = await rig.sendNowAnswer(rig.cards.get('pressed')!, () => refuse(rig))
    expect(rig.handedOver).toEqual(['first', 'second'])
    expect(answer.ok).toBe(false)
    const { refusal } = answer as { refusal: AgentSessionWireRefusal }
    expect(refusal.details).toEqual({ reason: 'earlierQueuedMessagesSent', ...facts })
    // As a client reads it back: the facts outlive the reply, and the notice names the cause.
    const failure = agentSessionRefusalFailure(refusal)
    expect(failure.details).toEqual(refusal.details)
    expect(agentSessionWriteNoticeParts(failure, 'send')).toEqual(parts)
  })

  it('removes the stale mail card from the queue', async () => {
    await rig.sendNowAnswer(rig.cards.get('pressed')!, () => rig.owed.set('term_sender', 'stale'))
    expect(rig.state('pressed')).toBe('withdrawn')
  })

  it('reads as before on a client without the reason', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reason only a newer host names
    const failure = agentSessionRefusalFailure({
      code: 'agent_session_operation_invalid',
      details: { reason: 'aNewerReason', queuedCardRefusal: 'continuationSuperseded' }
    } as unknown as AgentSessionWireRefusal)
    expect(failure.details).toBeUndefined()
    expect(agentSessionWriteNoticeParts(failure, 'send')).toEqual(['notDoneSend'])
  })
})

describe('a pressed card that breaks after the steers ahead of it went', () => {
  it('says they went when its hand-off was not written, and logs what broke', async () => {
    rig.breaks.set('pressed', 'before')
    const answer = await rig.sendNowAnswer(rig.cards.get('pressed')!)
    expect(rig.handedOver).toEqual(['first', 'second'])
    expect(answer).toEqual({
      ok: false,
      refusal: expect.objectContaining({ details: { reason: 'earlierQueuedMessagesSent' } })
    })
    expect(rig.state('pressed')).toBe('waiting')
    expect(rig.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ error: expect.objectContaining({ message: 'disk full' }) })
    )
  })

  it('still throws when its hand-off was written before it broke', async () => {
    rig.breaks.set('pressed', 'after')
    await expect(rig.sendNowAnswer(rig.cards.get('pressed')!)).rejects.toThrow('lost the reply')
    expect(rig.handedOver).toEqual(['first', 'second', 'pressed'])
  })

  it('still throws when none went before it', async () => {
    rig = makeRig([card('pressed', 1)])
    rig.breaks.set('pressed', 'before')
    await expect(rig.sendNowAnswer(rig.cards.get('pressed')!)).rejects.toThrow('disk full')
  })

  it('says they went when stale mail could not be removed, and logs what broke', async () => {
    rig.breaks.set('withdraw', 'before')
    const answer = await rig.sendNowAnswer(rig.cards.get('pressed')!, () =>
      rig.owed.set('term_sender', 'stale')
    )
    expect(rig.handedOver).toEqual(['first', 'second'])
    expect(answer).toEqual({
      ok: false,
      refusal: expect.objectContaining({ details: { reason: 'earlierQueuedMessagesSent' } })
    })
    expect(rig.state('pressed')).toBe('waiting')
    expect(rig.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ error: expect.objectContaining({ message: 'withdraw failed' }) })
    )
  })

  it('still throws a failed removal of stale mail when none went before it', async () => {
    rig = makeRig([card('pressed', 1, true)])
    rig.owed.set('term_sender', 'stale')
    rig.breaks.set('withdraw', 'before')
    await expect(rig.sendNowAnswer(rig.cards.get('pressed')!)).rejects.toThrow('withdraw failed')
  })
})
