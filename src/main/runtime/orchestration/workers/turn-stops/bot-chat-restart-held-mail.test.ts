import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  createRuntimeRestoredMailRedrive,
  RESTORED_MAIL_RECHECK_MS,
  RESTORED_MAIL_TICK_MS
} from '../../mailbox/notifications/restored-mail-redrive'
import {
  allowBotChatRestartWake,
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent
} from '../../mailbox/structured-pointer/restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'

// Issue 63100: a bot chat holding other agents' mail when the app quit gets it after the restart,
// unless its owner stopped or closed it, its workspace sleeps, or the quit cut its turn.
const SESSION = testOrcaSessionId('6a7b8c9d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const MAILBOX = `orca_session_id:${SESSION}`

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

afterEach(async () => {
  vi.useRealTimers()
  allowBotChatRestartWake(null)
  offerMailToAnyAgent(MAILBOX)
  lane?.dispose()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = rig = db = undefined
})

type Quit = 'idle' | 'starting' | 'mid-turn' | 'stopped' | 'closed' | 'asleep'
type Failure = { resetsAt: number | null } | 'signed-out'
const MINUTE = 60_000

/** A bot chat holds a handoff the chat accepted while its agent worked, then the app quits. */
async function botChatHoldingMail(quit: Quit = 'idle', failure?: Failure) {
  let clock = NOW
  const database = new OrchestrationDb(':memory:')
  db = database
  // Read on each open: `starting` keeps a later start unproven until it is turned off.
  const options: Parameters<typeof createQueuedMessageTestRig>[0] = {
    sessionId: SESSION,
    restartable: true,
    now: () => clock,
    ...(failure
      ? {
          usageLimitAutoContinue: {
            isEnabled: () => false,
            isWorkspaceAsleep: () => false,
            subscribe: () => () => {}
          }
        }
      : {}),
    ...(quit === 'asleep'
      ? {
          usageLimitAutoContinue: {
            isEnabled: () => true,
            isWorkspaceAsleep: () => true,
            subscribe: () => () => {}
          }
        }
      : {})
  }
  const current = await createQueuedMessageTestRig(options)
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  const { sessions, lifetime } = current.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(current.providerEvents())
  if (!child?.generation || !sink) {
    throw new Error('expected the attached provider')
  }
  lane = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'codex',
    agentName: 'Bot',
    generation: child.generation,
    providerSessionId: 'fixture-thread',
    dialect: OPENCODE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  lane.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()

  const delivery = () =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => database,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Other bot', agent: null }),
      host: createStructuredMailboxPointerHost()
    })
  const deliverOnce = (): Promise<void> =>
    new Promise((resolve) => delivery().deliverForHandle(MAILBOX, undefined, resolve))

  current.adapter.steeringMode = () => 'queue'
  const message = database.messages.insertMessage({
    from: 'term_other_bot',
    to: MAILBOX,
    subject: 'Handoff',
    body: 'Handoff sent just before restart',
    type: 'handoff'
  })
  await deliverOnce()
  expect((await current.drafts()).map((card) => card.state)).toEqual(['waiting'])
  const owed = current.host.deps.queuedAgentMessageOwed
  current.host.deps.queuedAgentMessageOwed = () => 'unavailable'
  if (quit === 'stopped') {
    // What a person's Stop records; a quit records none.
    await current.journal().appendStopEvent({ reason: 'user-stop' }, child.fence)
    lane.apply([{ type: 'turn.end', turn: 'work', state: 'interrupted', at: NOW }])
    await sink.written?.()
    const pauses = await current.journal().queuedMessages.pauses()
    expect(pauses.map((pause) => pause.reason)).toEqual(['stopped'])
  } else if (quit !== 'mid-turn') {
    lane.apply([
      { type: 'turn.end', turn: 'work', state: 'completed', outcome: 'success', at: NOW }
    ])
    await sink.written?.()
  }
  if (failure === 'signed-out') {
    const turn = { fence: child.fence, name: 'signed-out' }
    await appendFailedTurn(current.journal(), turn, agentSessionFailureFact('notSignedIn'))
  } else if (failure) {
    await appendUsageLimitedTurn(current.journal(), { fence: child.fence, ...failure })
  }
  if (quit === 'starting') {
    // The agent rested, then the handoff started it again, and the app quit before it was ready.
    await current.host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    current.host.deps.queuedAgentMessageOwed = owed
    options.starting = true
    current.host.queued.refresh(SESSION)
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('starting'))
    await current.host.flushAllStreamedEvents({ trigger: 'quit' })
    delete options.starting
  } else {
    await current.host.flushAllStreamedEvents({ trigger: 'quit' })
  }
  if (quit === 'closed') {
    await current.store.backfillBackgroundSessions(() => false)
    await current.store.setSessionTabVisibility(SESSION, false)
  }
  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
  const journal = (await current.host.conversation(SESSION)).journal
  const restartHeld = async () =>
    (await journal.queuedMessages.pauses()).some((pause) => pause.reason === 'restarted')
  expect(await restartHeld()).toBe(true)
  const starts = current.starts.mock.calls.length
  const dispatches = current.dispatch.mock.calls.length

  /** The launch redrive's real pass: offers restored mail to chats whose agent may run. */
  const launchRedrive = (inFlight?: Promise<void>) => {
    const offered: string[] = []
    const passes: Promise<void>[] = []
    const redrive = createRuntimeRestoredMailRedrive({
      hasDb: () => true,
      closedForQuit: () => false,
      resolveTarget: (handle) => (handle === MAILBOX ? { sessionId: SESSION } : null),
      deliver: (handle) => {
        offered.push(handle)
        offerRestoredMailOnlyToRunningAgent(handle)
        passes.push(deliverOnce())
        return inFlight ? passes.at(-1)!.then(() => inFlight) : passes.at(-1)
      }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    redrive.start([MAILBOX])
    vi.advanceTimersByTime(RESTORED_MAIL_RECHECK_MS[0] + RESTORED_MAIL_TICK_MS)
    redrive.stop()
    vi.useRealTimers()
    return { offered, passes }
  }

  const expectHandedOverOnce = async () => {
    await eventually(() => {
      expect(current.starts.mock.calls.length).toBe(starts + 1)
      expect(current.dispatch.mock.calls.length).toBe(dispatches + 1)
    })
    const dispatched = current.dispatch.mock.calls[dispatches]![0]
    expect(JSON.stringify(dispatched.body)).toContain('Handoff sent just before restart')
    expect(await restartHeld()).toBe(false)
    await current.settleAccepted(dispatched.clientMessageId, 'msg-handoff')
  }

  const expectStillHeld = async () => {
    // A delivery pass of its own: it would start the agent if anything no longer held the card.
    await current.host.queued.refresh.andDeliver(SESSION)
    expect(current.starts.mock.calls.length).toBe(starts)
    expect(current.dispatch.mock.calls.length).toBe(dispatches)
    expect((await current.drafts()).map((card) => card.state)).toEqual(['waiting'])
    expect(await restartHeld()).toBe(true)
    expect(database.inbox.getMessageById(message.id)?.read).toBeFalsy()
  }

  /** Moves the clock past the limit and sweeps until the limit lets the mail go, if it ever does. */
  const passLimit = async (from: number) => {
    const { queuedMessages } = journal
    for (let minute = from; minute < from + 8 && !queuedMessages.releasedMailTurn; minute++) {
      clock = NOW + minute * MINUTE
      await current.host.usageLimitContinue.tick()
    }
    return queuedMessages.releasedMailTurn !== undefined
  }

  /** The agent's start voids the limit's release, so the next sweeps give it again, as in the app. */
  const sweepUntilHandedOver = () =>
    eventually(async () => {
      clock += MINUTE
      await current.host.usageLimitContinue.tick()
      expect(current.dispatch.mock.calls.length).toBe(dispatches + 1)
    })

  return {
    current,
    restartHeld,
    passLimit,
    sweepUntilHandedOver,
    launchRedrive,
    deliverOnce,
    expectHandedOverOnce,
    expectStillHeld
  }
}

const allowThisChat = () => allowBotChatRestartWake((sessionId) => sessionId === SESSION)

it('leaves a bot chat held when the quit cut its turn, with no restart offer recorded', async () => {
  const chat = await botChatHoldingMail('mid-turn')
  expect(await chat.current.restartOffers()).toEqual([])
  allowThisChat()
  const { offered, passes } = chat.launchRedrive()
  expect(offered).toEqual([MAILBOX])
  await Promise.all(passes)
  await chat.expectStillHeld()
})

it('hands the handoff over once when an ordinary pass overlaps the launch redrive', async () => {
  const chat = await botChatHoldingMail()
  allowThisChat()
  const ordinary = chat.deliverOnce()
  const { passes } = chat.launchRedrive()
  await chat.expectHandedOverOnce()
  await Promise.all([ordinary, ...passes])
  await chat.current.host.queued.refresh.andDeliver(SESSION)
  expect(
    chat.current.dispatch.mock.calls.filter(([call]) =>
      JSON.stringify(call.body).includes('Handoff sent just before restart')
    )
  ).toHaveLength(1)
})

it.each([
  { limit: 'names no reset', resetsAt: null, ends: 10 },
  { limit: 'names a reset', resetsAt: NOW + 5 * MINUTE, ends: 5 },
  { limit: 'ended while Orca was closed', resetsAt: NOW + 5 * MINUTE, ends: 600 }
])('hands the handoff over once after a limit that $limit', async ({ resetsAt, ends }) => {
  const chat = await botChatHoldingMail('idle', { resetsAt })
  allowThisChat()
  await Promise.all(chat.launchRedrive().passes)
  await chat.expectStillHeld()

  expect(await chat.passLimit(ends)).toBe(true)
  await chat.sweepUntilHandedOver()
  await chat.expectHandedOverOnce()
  await Promise.all(chat.launchRedrive().passes)
  expect(
    chat.current.dispatch.mock.calls.filter(([call]) =>
      JSON.stringify(call.body).includes('Handoff sent just before restart')
    )
  ).toHaveLength(1)
})

it.each([
  { hold: 'a sign-in failure', quit: 'idle', failure: 'signed-out' },
  { hold: 'its owner’s Stop before the limit', quit: 'stopped', failure: { resetsAt: null } }
] as const)('leaves a bot chat held by $hold', async ({ quit, failure }) => {
  const chat = await botChatHoldingMail(quit, failure)
  allowThisChat()
  await chat.passLimit(10)
  await Promise.all(chat.launchRedrive().passes)
  await chat.expectStillHeld()
})

it('lifts the restart hold when the limit ends while the launch redrive still has the chat', async () => {
  const chat = await botChatHoldingMail('idle', { resetsAt: null })
  allowThisChat()
  const redrive = Promise.withResolvers<void>()
  await Promise.all(chat.launchRedrive(redrive.promise).passes)
  // ast-grep-ignore: test-no-real-time-wait -- the journal's own redrive (300 ms) must have passed, or it looks again and hides a lost release
  await new Promise((resolve) => setTimeout(resolve, 600))
  await chat.expectStillHeld()
  expect(await chat.passLimit(10)).toBe(true)
  await eventually(async () => expect(await chat.restartHeld()).toBe(false))
  redrive.resolve()
  await chat.sweepUntilHandedOver()
  await chat.expectHandedOverOnce()
})

it.each([SESSION, 'bot-group-member-live'])(
  'still starts a chat that never restarted for the next handoff after a limit (%s)',
  async (sessionId) => {
    let clock = NOW
    const mailbox = `orca_session_id:${sessionId}`
    const database = new OrchestrationDb(':memory:')
    db = database
    const current = await createQueuedMessageTestRig({
      sessionId,
      restartable: true,
      now: () => clock,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    })
    rig = current
    setStructuredAgentSessionHost(current.host)
    allowBotChatRestartWake((id) => id === SESSION)
    await current.store.setSessionTabVisibility(sessionId, true)
    const { sessions, lifetime } = current.host.collaboratorsForTests()
    await eventually(() => expect(sessions.get(sessionId)?.child?.phase).toBe('ready'))
    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => database,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: () => ({ sessionId, dispatchId: null }),
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Other bot', agent: null }),
      host: createStructuredMailboxPointerHost()
    })
    const handOff = (body: string) => {
      const message = { from: 'term_other_bot', to: mailbox, subject: body, body }
      database.messages.insertMessage({ ...message, type: 'handoff' })
      delivery.deliverForHandle(mailbox)
    }
    const journal = async () => (await current.host.conversation(sessionId)).journal
    const fence = () => current.store.getRecord(sessionId)!.lease.runtimeFence
    const rest = () =>
      current.host.serialize(sessionId, () =>
        lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
      )
    const sent = (count: number) =>
      eventually(async () => {
        clock += MINUTE
        await current.host.usageLimitContinue.tick()
        expect(current.dispatch.mock.calls.length).toBe(count)
      })
    await appendUsageLimitedTurn(await journal(), { fence: fence(), resetsAt: null })
    handOff('first')
    await eventually(async () => expect((await journal()).queuedMessages.waitingCount()).toBe(1))
    await rest()
    clock = NOW + 10 * MINUTE
    await sent(1)
    const { clientMessageId } = current.dispatch.mock.calls[0]![0]
    await current.settleAccepted(clientMessageId, 'first')
    await (
      await journal()
    ).appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'first', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'first',
        userItemId: agentJournalSubmissionKey(clientMessageId),
        state: 'completed',
        outcome: 'success',
        startedAt: clock,
        completedAt: clock
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await rest()

    handOff('second')
    await sent(2)
    expect(JSON.stringify(current.dispatch.mock.calls[1]![0].body)).toContain('second')
  }
)
