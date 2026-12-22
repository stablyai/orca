import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { HOST_TEST_NOW as NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  createRuntimeRestoredMailRedrive,
  RESTORED_MAIL_RECHECK_MS,
  RESTORED_MAIL_TICK_MS
} from '../../mailbox/notifications/restored-mail-redrive'
import {
  allowBotChatRestartWake,
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent,
  restoredMailNeedsRunningAgent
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

/** A bot chat holds a handoff the chat accepted while its agent worked, then the app quits. */
async function botChatHoldingMail(quit: Quit = 'idle') {
  const database = new OrchestrationDb(':memory:')
  db = database
  // Read on each open: `starting` keeps a later start unproven until it is turned off.
  const options: Parameters<typeof createQueuedMessageTestRig>[0] = {
    sessionId: SESSION,
    restartable: true,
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
  const message = database.insertMessage({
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
  if (quit === 'starting') {
    // The agent rested, then the handoff started it again, and the app quit before it was ready.
    await current.host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    current.host.deps.queuedAgentMessageOwed = owed
    options.starting = true
    current.host.wakeQueuedMessages(SESSION)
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
  const launchRedrive = () => {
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
        return passes.at(-1)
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
    await current.host.wakeQueuedMessages.andDeliver(SESSION)
    expect(current.starts.mock.calls.length).toBe(starts)
    expect(current.dispatch.mock.calls.length).toBe(dispatches)
    expect((await current.drafts()).map((card) => card.state)).toEqual(['waiting'])
    expect(await restartHeld()).toBe(true)
    expect(database.getMessageById(message.id)?.read).toBeFalsy()
  }

  return { current, launchRedrive, deliverOnce, expectHandedOverOnce, expectStillHeld }
}

const allowThisChat = () => allowBotChatRestartWake((sessionId) => sessionId === SESSION)

it('hands a restart-held handoff to a bot chat at launch once this start knows the quit did not cut it', async () => {
  const chat = await botChatHoldingMail()
  allowThisChat()
  const { offered, passes } = chat.launchRedrive()
  expect(offered).toEqual([MAILBOX])
  await chat.expectHandedOverOnce()
  await Promise.all(passes)
})

it('hands a handoff over at launch when the app quit while the bot chat agent was still starting', async () => {
  const chat = await botChatHoldingMail('starting')
  const lease = chat.current.store.getRecord(SESSION)?.lease
  expect(lease?.deathEvidence?.evictedIdle).toBeUndefined()
  expect(lease?.deathEvidence?.runtimeEnd).toBeUndefined()
  allowThisChat()
  const { offered, passes } = chat.launchRedrive()
  expect(offered).toEqual([MAILBOX])
  await chat.expectHandedOverOnce()
  await Promise.all(passes)
})

it('leaves the handoff held while it is not known what the last run cut, or the chat is no bot chat', async () => {
  const chat = await botChatHoldingMail('starting')
  expect(chat.launchRedrive().offered).toEqual([])
  await chat.deliverOnce()
  await chat.expectStillHeld()

  allowBotChatRestartWake(() => false)
  expect(chat.launchRedrive().offered).toEqual([])
  await chat.expectStillHeld()
})

it('leaves a bot chat held when the quit cut its turn, with no restart offer recorded', async () => {
  const chat = await botChatHoldingMail('mid-turn')
  expect(await chat.current.restartOffers()).toEqual([])
  allowThisChat()
  const { offered, passes } = chat.launchRedrive()
  expect(offered).toEqual([MAILBOX])
  await Promise.all(passes)
  await chat.expectStillHeld()
})

it('leaves a bot chat held when its owner stopped it', async () => {
  const chat = await botChatHoldingMail('stopped')
  allowThisChat()
  await Promise.all(chat.launchRedrive().passes)
  await chat.expectStillHeld()
})

it.each(['closed', 'asleep'] as const)(
  'leaves a %s bot chat held without offering its mail',
  async (quit) => {
    const chat = await botChatHoldingMail(quit)
    allowThisChat()
    expect(chat.launchRedrive().offered).toEqual([])
    await chat.expectStillHeld()
  }
)

it('hands the handoff over once when an ordinary pass overlaps the launch redrive', async () => {
  const chat = await botChatHoldingMail()
  allowThisChat()
  const ordinary = chat.deliverOnce()
  const { passes } = chat.launchRedrive()
  await chat.expectHandedOverOnce()
  await Promise.all([ordinary, ...passes])
  await chat.current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(
    chat.current.dispatch.mock.calls.filter(([call]) =>
      JSON.stringify(call.body).includes('Handoff sent just before restart')
    )
  ).toHaveLength(1)
})

it('hands the handoff over when the database opens after the chat host, through the ordinary pass', async () => {
  const chat = await botChatHoldingMail()
  allowThisChat()
  await chat.deliverOnce()
  await chat.expectHandedOverOnce()
})

class RestartMailRuntime extends OrcaRuntimeService {
  get mailbox() {
    return this.orchestrationMailboxNotifications
  }
}

it('keeps a new reply deliverable when startup recovery joins its pass', async () => {
  rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  await rig.store.setSessionTabVisibility(SESSION, true)
  await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
  await rig.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(rig.host)
  rig.dispatch.mockResolvedValue({
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: 'fixture-thread', turnId: 'reply', ordinal: 0 }
  })

  db = new OrchestrationDb(':memory:')
  const runtime = new RestartMailRuntime(null)
  runtime.setOrchestrationDb(db)
  const { mailbox } = runtime
  const item = {
    from: 'orca:items',
    to: MAILBOX,
    type: 'status',
    orcaAuthored: 'item-mail'
  } as const
  const old = db.insertMessage({ ...item, subject: 'Earlier update' })
  mailbox.deliverForHandle(MAILBOX)
  await mailbox.deliverRestoredForHandle(MAILBOX)
  expect(db.getMessageById(old.id)?.read).toBe(0)

  const reply = db.insertMessage({ ...item, subject: 'Owner answer', body: 'Friday afternoon' })
  mailbox.notifyMessageArrived(MAILBOX, 'status', undefined, reply.id)
  // Let the arrival start its pass before recovery joins it.
  await Promise.resolve()
  await mailbox.deliverRestoredForHandle(MAILBOX)
  expect(db.getMessageById(reply.id)?.read).toBe(1)
  expect(restoredMailNeedsRunningAgent(MAILBOX)).toBe(true)
})
