import { afterEach, describe, expect, it, vi } from 'vitest'

const journal = vi.hoisted(() => {
  const items: unknown[] = []
  // What the leave's read of its turn waits on, when a test holds it.
  const reading: { held: Promise<unknown> } = { held: Promise.resolve() }
  return { items, reading }
})
vi.mock('../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'session-bot1' ? { id: 'bot1', name: 'Reviewer' } : null
}))
vi.mock('../bots/chats/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => {
        await journal.reading.held
        return { snapshot: { items: journal.items, submissions: [] } }
      }
    })
  })
}))
import type {
  ConnectorAck,
  ConnectorConversation
} from '../../shared/connectors/connector-cloud-contract'
import { findLink } from '../external-conversations/external-conversation-links'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import { closeTestStores, createStore } from '../persistence/persistence-test-harness'
import { ConversationChain } from '../external-conversations/external-conversation-chain'
import { ConnectorDeliveryAcks } from './connector-delivery-acks'
import { fakeMachine } from './fake-connector-seam.test-fixture'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connectors/connector-leave-thread'
import { leaveLines } from '../external-conversations/external-conversation-leave-lines'
import {
  botHome,
  connector,
  ELSEWHERE,
  FIRST,
  MUTED,
  reopenOrchestration,
  SECOND,
  send,
  start,
  THREAD,
  threadMuteStores
} from './connector-thread-mute-admission.test-fixture'

threadMuteStores()

// A leave line waits behind a save to disk: the fake cloud's posts, timers and saves wake the checks
// waiting on them, so a slow disk delays a test rather than failing it.
const waiting = new Set<() => void>()
const noteChange = () => waiting.forEach((check) => check())
const waitUntil = (done: () => boolean) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (done()) {
        waiting.delete(check)
        resolve()
      }
    }
    waiting.add(check)
    check()
  })

afterEach(() => {
  waiting.clear()
})

const TURN_ID = 1_800_000_000_300

/** `orca bot reply --leave-thread` from bot1's chat, which answers FIRST, while a member's request
 *  in that thread runs. */
function leaver(
  store: ReturnType<typeof createStore>,
  ahead: Promise<unknown> = Promise.resolve(),
  queue?: (
    key: ConnectorConversation,
    work: (signal: AbortSignal) => Promise<unknown>
  ) => Promise<unknown>
) {
  journal.items = [
    {
      itemId: 'u1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'user',
        text: 'thanks, you can leave this thread now',
        origin: 'connector',
        asker: { role: 'member', userId: 'U1', messageRef: `slack:${THREAD}:1800000000.000250` },
        connectorConversation: FIRST,
        leaveEligible: true
      }
    },
    {
      itemId: 't1',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
    }
  ]
  const posted: unknown[] = []
  const features = ['sends.mentioned']
  // The cloud's hello answered (else its features are unknown), and the turn end still queued for it.
  const cloudState = { answered: true, endPending: false }
  // Whether a try read an empty feature set, so a test can wait for the try that saw it.
  const featureReads = { sawNone: false }
  // What the cloud answers each post, in turn; it posts while it answers ok.
  const answers: ({ ok: true } | { ok: false; status: number | null; error: string | null })[] = []
  const cloud = {
    cloudFeatures: () => {
      featureReads.sawNone ||= features.length === 0
      noteChange()
      return cloudState.answered ? new Set(features) : null
    },
    turnEndPending: () => cloudState.endPending,
    reply: async (reply: unknown) => {
      const answer = answers.shift() ?? { ok: true as const }
      if (answer.ok) {
        posted.push(reply)
        noteChange()
      }
      return answer
    }
  }
  const bots = {
    lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
    // A cloud that marks a reply mentioning the bot, so a mention can bring it back.
    getConnectorCloud: () => ({ cloudFeatures: () => new Set(features) }),
    getExternalConversationSeam: () => ({
      replyTarget: () => ({ key: FIRST, turnId: TURN_ID }),
      // The thread's queue: deliveries ahead of the leave run first.
      queued:
        queue ??
        (async (_key: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
          await ahead
          return void (await work(new AbortController().signal))
        })
    }),
    records: { enabled: () => true }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
  const context = {
    runtime: { parts: { bots, host: { requireStore: () => store } } }
  } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
  // As Orca verified the caller: the bot's own chat, unless a test names another.
  const leave = (caller = 'session-bot1') =>
    CONNECTOR_LEAVE_THREAD_METHOD.handler(
      { sessionId: 'session-bot1' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller identity this method reads.
      { ...context, orchestrationCaller: { sessionId: caller } } as typeof context
    )
  // What the turn's end, or a restart, posts with.
  const timers: (() => void)[] = []
  const lines = (on = store, deps: Partial<Parameters<typeof leaveLines>[0]> = {}) =>
    leaveLines({
      store: on,
      cloud: () => cloud,
      setTimer: (run) => {
        timers.push(run)
        noteChange()
      },
      flush: () =>
        on.flushPendingOrThrowAsync({ drainToStableGeneration: false }).finally(noteChange),
      ...deps
    })
  const link = () => findLink(store, FIRST)!.link
  return { leave, posted, lines, link, answers, timers, features, featureReads, cloudState }
}

describe('a muted bot thread', () => {
  it.each([null, 'fixture-account'])(
    'replays a saved muted start without pickup after restart (reply outbox %s)',
    async (outbox) => {
      const before = connector(await botHome({ first: true }))
      const quiet = start(FIRST, 'quiet after leaving', {
        mentioned: false,
        automations: [
          {
            automationId: 'a1',
            triggerId: 't1',
            botId: 'bot1',
            event: { key: THREAD, actorId: 'U1', occurredAt: 1_800_000_000_000, text: 'quiet' }
          }
        ]
      })
      const muted = { ...MUTED, inTurn: true }
      const ordinary = start(ELSEWHERE, 'ordinary start', { mentioned: true })
      expect(await before.deliver(quiet)).toEqual(muted)
      expect(await before.deliver(quiet)).toEqual(muted)
      expect(await before.deliver(ordinary)).toEqual({ outcome: 'accepted' })
      expect(before.starts).toEqual([ordinary.prompt])
      expect(before.automationsTaken).toEqual([])

      await closeTestStores()
      reopenOrchestration()
      const after = connector(createStore())
      const sent: ConnectorAck[] = []
      const acks = new ConnectorDeliveryAcks({
        seam: after.seam,
        host: after.host,
        machine: { ...fakeMachine(() => null), ...after.machine },
        send: async (batch) => {
          sent.push(...batch)
          return null
        },
        helloRev: () => 1,
        random: () => 0.5,
        signal: new AbortController().signal
      })
      try {
        // The first process wrote these receipts but the service can still be waiting for its acks.
        acks.deliverAll([quiet, ordinary], () => 60_000, outbox)
        await expect.poll(() => acks.settled).toBe(true)
        expect(sent.filter((ack) => ack.deliveryId === quiet.deliveryId)).toEqual([
          { deliveryId: quiet.deliveryId, step: 'done', result: muted }
        ])
        expect(sent.filter((ack) => ack.deliveryId === ordinary.deliveryId)).toEqual([
          { deliveryId: ordinary.deliveryId, step: 'received' },
          { deliveryId: ordinary.deliveryId, step: 'done', result: { outcome: 'accepted' } }
        ])

        sent.length = 0
        acks.deliverAll([{ ...quiet, prompt: 'different payload' }], () => 60_000, outbox)
        await expect.poll(() => acks.settled).toBe(true)
        expect(sent).toEqual([
          {
            deliveryId: quiet.deliveryId,
            step: 'done',
            result: { outcome: 'refused', reason: 'delivery_id_reused' }
          }
        ])
        expect(after.starts).toEqual([])
        expect(after.automationsTaken).toEqual([])
      } finally {
        acks.stop()
      }
    }
  )

  it('admits no unmentioned reply, and one turn for a mention that unmutes it on disk', async () => {
    const store = await botHome({ first: true })
    const { deliver, turns } = connector(store)

    const quiet = send(FIRST, 'fyi, the build is green')
    expect(await deliver(quiet)).toEqual(MUTED)
    expect(await deliver(quiet)).toEqual(MUTED)
    // Nor do the automations it matched: the cloud is told they were taken, so it starts none.
    const automations = [
      {
        automationId: 'auto-1',
        triggerId: 't1',
        botId: 'bot1',
        event: { key: THREAD, actorId: 'U1', occurredAt: 1_800_000_000_000, text: 'deploy done' }
      }
    ]
    const matched = send(FIRST, 'deploy done', { automations })
    const taken = { ...MUTED, inTurn: true }
    expect(await deliver(matched)).toEqual(taken)
    expect(await deliver(matched)).toEqual(taken)
    expect(turns).toEqual([])

    // The mention was stripped from its words: only the flag says it was there.
    const mention = send(FIRST, 'can you look at the failing test', { mentioned: true })
    expect(await deliver(mention)).toEqual({ outcome: 'accepted' })
    expect(await deliver(mention)).toEqual({ outcome: 'accepted' })
    expect(turns).toEqual(['can you look at the failing test'])
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: false })

    await closeTestStores()
    const reopened = createStore()
    expect(readThreadMute(reopened, FIRST)).toEqual({ botId: 'bot1', muted: false })
    expect(readThreadMute(reopened, SECOND)).toEqual({ botId: 'bot2', muted: false })
  })
})

describe('a bot that leaves its thread', () => {
  it('stays left across a restart, for that bot and thread only, until a mention', async () => {
    const store = await botHome({})
    const { leave, posted, lines } = leaver(store)

    expect(await leave()).toEqual({ ok: true })
    // Asked again in the same turn: already left, and its line is owed once.
    expect(await leave()).toEqual({ ok: true, already: true })
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: true, leaveLine: TURN_ID })

    // Orca quit before the turn ended: the line owed is posted once it watches again, then no more.
    await closeTestStores()
    const reopened = createStore()
    expect(readThreadMute(reopened, FIRST)).toEqual({
      botId: 'bot1',
      muted: true,
      leaveLine: TURN_ID
    })
    expect(readThreadMute(reopened, SECOND)).toEqual({ botId: 'bot2', muted: false })
    expect(readThreadMute(reopened, ELSEWHERE)).toEqual({ botId: 'bot1', muted: false })
    lines(reopened).resume(() => null)
    await waitUntil(() => !lines(reopened).owed(FIRST, TURN_ID))
    lines(reopened).resume(() => null)
    expect(posted).toEqual([
      expect.objectContaining({
        text: 'Left this thread. @mention the agent to bring it back.',
        turnId: TURN_ID,
        turnFor: 'none'
      })
    ])
    expect(readThreadMute(reopened, FIRST)).toEqual({ botId: 'bot1', muted: true })

    const after = connector(reopened)
    const quiet = send(FIRST, 'thanks all')
    expect(await after.deliver(quiet)).toEqual(MUTED)
    expect(await after.deliver(quiet)).toEqual(MUTED)
    await after.deliver(send(SECOND, 'thanks all'))
    await after.deliver(send(ELSEWHERE, 'and here'))
    expect(after.turns).toEqual(['thanks all', 'and here'])
    await after.deliver(send(FIRST, 'one more thing', { mentioned: true }))
    expect(after.turns).toEqual(['thanks all', 'and here', 'one more thing'])
    expect(readThreadMute(reopened, FIRST)).toEqual({ botId: 'bot1', muted: false })
  })

  it('whose save fails is refused, owes nothing, and silences no reply sent meanwhile', async () => {
    const store = await botHome({})
    const { leave, posted, lines, link } = leaver(store)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let fail = (): void => {}
    vi.spyOn(store, 'flushPendingOrThrowAsync').mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('disk full'))))
    )
    const { deliver, turns } = connector(store)

    const leaving = leave()
    await expect.poll(() => readThreadMute(store, FIRST)).toMatchObject({ muted: true })
    // Asked again while it saves: answered as what was saved, never "already" first.
    const again = leave()
    // A turn end posting its line while the save is on its way waits for it.
    lines().post(link(), TURN_ID)
    for (let tick = 0; tick < 10; tick++) {
      await Promise.resolve()
    }
    expect(posted).toEqual([])
    // A reply while the save is on its way waits for it, so the failed save swallows nothing.
    const replied = deliver(send(FIRST, 'still there?'))
    fail()
    await expect(leaving).rejects.toMatchObject({ code: 'thread_mute_not_saved' })
    await expect(again).rejects.toMatchObject({ code: 'thread_mute_not_saved' })
    await replied
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: false })
    expect(lines().owed(link(), TURN_ID)).toBe(false)
    expect(posted).toEqual([])
    expect(turns).toEqual(['still there?'])
  })

  it('keeps a line that couldn\u2019t post owed until it posts, and drops one refused for good', async () => {
    const store = await botHome({})
    const { leave, posted, lines, link, answers, timers } = leaver(store)
    const warn = vi.spyOn(console, 'warn').mockImplementation(noteChange)
    await leave()
    const own = lines()
    // A turn end deciding its line holds it from a reconnect's resume.
    own.ending(link(), TURN_ID)
    own.resume(() => null)
    expect(posted).toEqual([])
    // Checked again once that end's hold runs out, in case it never finished.
    const recheck = timers.shift()!
    // Busy past every listed wait: still owed, and the next watch posts it once.
    answers.push(
      ...Array.from({ length: 7 }, () => ({ ok: false as const, status: 503, error: null }))
    )
    own.post(link(), TURN_ID)
    for (let tries = 0; tries < 6; tries++) {
      await waitUntil(() => timers.length === 1)
      timers.shift()!()
    }
    // The last wait ran out: it says so, and is still owed.
    await waitUntil(() => warn.mock.calls.some(([said]) => String(said).includes('could not post')))
    expect(own.owed(link(), TURN_ID) && timers.length === 0).toBe(true)
    expect(posted).toEqual([])
    own.resume(() => null)
    await waitUntil(() => !own.owed(link(), TURN_ID))
    expect(posted).toHaveLength(1)
    recheck()
    expect(posted).toHaveLength(1)
  })

  it('silences a reply sent while the leave waits its turn in the thread\u2019s queue', async () => {
    const store = await botHome({})
    let go = (): void => {}
    const { leave } = leaver(store, new Promise<void>((resolve) => (go = resolve)))
    const { deliver, turns } = connector(store)

    const leaving = leave()
    const replied = deliver(send(FIRST, 'sounds good, thanks'))
    go()
    expect(await leaving).toEqual({ ok: true })
    expect(await replied).toEqual(MUTED)
    expect(turns).toEqual([])
  })

  it('never leaves for a chat other than the one asking', async () => {
    const store = await botHome({})
    const { leave } = leaver(store)
    await expect(leave('session-bot2')).rejects.toMatchObject({ code: 'not_a_bot_session' })
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: false })
  })

  it('never saves after a Stop that landed while it read its turn', async () => {
    const store = await botHome({})
    const chain = new ConversationChain(new AbortController().signal)
    let read = (): void => {}
    journal.reading.held = new Promise<void>((resolve) => (read = resolve))
    let began = (): void => {}
    const running = new Promise<void>((resolve) => (began = resolve))
    const { leave } = leaver(store, undefined, (_key, work) =>
      chain.after('thread', async (signal) => {
        began()
        return await work(signal)
      })
    )

    const leaving = leave()
    await running
    // The read lands right as the Stop does, before the Stop's answer reaches the leave.
    void chain.cancel('thread', 'conversation_cancelled')
    read()
    await expect(leaving).rejects.toMatchObject({ code: 'thread_mute_not_saved' })
    journal.reading.held = Promise.resolve()
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: false })
  })
})
