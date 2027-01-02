import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import * as runtime from '../../../agent-session/records/agent-session-runtime-attribution'
import { continueStructuredAgentSessionsAtLaunch } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { workerRestartChats } from './interrupted-chat-worker'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { worker } from './chat-worker-move.test-fixture'
import {
  allowWorkerTerminalAutoClose,
  keepWorkerTerminalOpen
} from '../../db/worker-terminal/worker-terminal-user-keep'
import { rig } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { reportWorkerStopsAcrossRestart } from './restart-worker-stop-report'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  daemon,
  INSTANCE,
  relay,
  relayed
} from '../../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { installProviderRelayRoute } from '../../../../provider-relay/app-provider-relays'

// A released Codex worker's thread is archived by the real CLI.
vi.mock(import('../../../../codex/history/archive/codex-thread-archive'), async (original) => ({
  ...(await original()),
  archiveCodexThreadSoon: vi.fn()
}))

let incarnation = 0
function nextRuntime() {
  vi.spyOn(runtime, 'agentSessionRuntimeIncarnation').mockReturnValue(`runtime-${++incarnation}`)
}
beforeEach(nextRuntime)
afterEach(() => {
  installProviderRelayRoute(null)
  setStructuredAgentSessionHost(null)
})

async function restart(w: Awaited<ReturnType<typeof worker>>, beforeReport?: () => Promise<void>) {
  rig.host.stopDelivery()
  nextRuntime()
  await rig.crashRestartHostFromDisk()
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  const launch = await continueStructuredAgentSessionsAtLaunch({
    restartResume: host.restartResume,
    store,
    startedAt: HOST_TEST_NOW,
    previousRunStartedAt: async () => 1,
    resumeWorkOnRestart: () => true
  })
  await beforeReport?.()
  await reportWorkerStopsAcrossRestart({
    db: w.db,
    runtimeId: 'restarted',
    reportDeps: w.deps,
    reportRestingPane: async () => {},
    reportUnconfirmedStart: async () => {},
    chats: workerRestartChats(host, launch.automatic, launch.cutByLastRun)
  })
  return launch.cutByLastRun.has(id)
}

async function closeWithoutNotification() {
  const w = await worker({ resting: true, durable: true })
  await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
  await rig.store.setSessionTabVisibility(id, true)
  await rig.store.backfillBackgroundSessions(() => false)
  await rig.store.setSessionTabVisibility(id, false)
  expect(rig.store.isSessionExplicitlyClosed(id)).toBe(true)
  return w
}

it('settles an explicitly closed worker once when the close notification was lost', async () => {
  const w = await closeWithoutNotification()
  const read = () => w.db.dispatches.getDispatchContextById(w.dispatch.id)
  expect(read()?.status).toBe('dispatched')
  await restart(w)
  expect(read()?.status).toBe('failed')
  await restart(w)
  expect(read()).toMatchObject({ failure_count: 1, termination_reason: 'operator_close' })
  expect(w.mail()).toHaveLength(1)
})

/** Quit hands the agent to the terminal daemon, which releases the lease as if the agent had exited. */
function keepAgentInDaemon() {
  const { store } = rig
  const read = store.getConversation.bind(store)
  vi.spyOn(store, 'getConversation').mockImplementation((key) => {
    const record = read(key)
    return record && { ...record, lastRunPlacement: { ...relayed(1, 2), outcomeLost: true } }
  })
  const client = daemon(INSTANCE, () => [relay('r-1')])
  installProviderRelayRoute({
    appVersion: '1.0.0',
    idleStopMs: () => null,
    current: async () => client,
    all: async () => [client]
  })
}

it.each(['reassigned', 'still running in the daemon'])(
  'leaves a worker %s alone after a missed close',
  async (scenario) => {
    const w = await closeWithoutNotification()
    await restart(w, async () => {
      if (scenario === 'reassigned') {
        w.reassign()
      } else {
        keepAgentInDaemon()
      }
    })
    expect(w.db.dispatches.getDispatchContextById(w.dispatch.id)).toMatchObject({
      status: 'dispatched',
      failure_count: 0
    })
    expect(w.mail()).toEqual([])
  }
)

function readStop({ db, dispatch }: Awaited<ReturnType<typeof worker>>) {
  const { status, failure_count } = db.dispatches.getDispatchContextById(dispatch.id)!
  return {
    status,
    failure_count,
    worker: db.workerDispatches.getWorkerDispatch(dispatch.id)?.state
  }
}

/** Production settles the ended run's leases before it continues or reports any chat. */
const reconcileLeases = () => rig.host.reconcileRestartLeases()

it.each(['stopping', 'stop_unknown'])(
  'settles a stop left %s once its agent is proven gone',
  async (state) => {
    const w = await worker({ resting: true, durable: true })
    w.db.messages.insertMessage({
      from: 'term_coordinator',
      to: `dispatch:${w.dispatch.id}`,
      subject: 'More work',
      body: 'more',
      type: 'status'
    })
    w.db.workerStops.beginWorkerStop(w.dispatch.id, 'ended-runtime')
    if (state === 'stop_unknown') {
      w.db.workerStops.markWorkerStopUnknown(w.dispatch.id, 'The close was not proven.')
    }
    await restart(w, reconcileLeases)
    await restart(w, reconcileLeases)
    expect(readStop(w)).toEqual({ status: 'failed', failure_count: 0, worker: 'stopped' })
    expect(w.mail()).toHaveLength(1)
  }
)

async function stopLeftInVisibleChat() {
  const w = await worker({ resting: true, durable: true })
  await rig.store.setSessionTabVisibility(id, true)
  w.db.messages.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${w.dispatch.id}`,
    subject: 'More work',
    body: 'more',
    type: 'status'
  })
  w.db.workerStops.beginWorkerStop(w.dispatch.id, 'ended-runtime')
  return w
}

it('closes the visible chat of a stop cut off by a restart and releases its archived worker', async () => {
  const w = await stopLeftInVisibleChat()
  const { db, dispatch } = w
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)!
  db.terminalArchives.storeWorkerTerminalArchive({
    dispatchId: dispatch.id,
    resourceId: resource.id,
    kind: 'transcript_pin',
    content: '{}'
  })
  await restart(w, reconcileLeases)
  await restart(w, reconcileLeases)
  expect(readStop(w)).toEqual({ status: 'failed', failure_count: 0, worker: 'stopped' })
  expect(rig.host.tabs.getSessionTabId(id)).toBeNull()
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe(
    'released'
  )
  expect(w.mail()).toHaveLength(1)
})

it.each(['a person wrote since', 'the user keeps its chat open', 'closing its chat fails'])(
  'keeps a cut-off stop retryable when %s',
  async (scenario) => {
    const w = await stopLeftInVisibleChat()
    await restart(w, async () => {
      await reconcileLeases()
      if (scenario === 'closing its chat fails') {
        vi.spyOn(rig.host, 'close').mockRejectedValue(new Error('close failed'))
        return
      }
      if (scenario === 'the user keeps its chat open') {
        const { db, dispatch } = w
        const pane = db.dispatches.getDispatchContextById(dispatch.id)!.assignee_pane_key!
        expect(keepWorkerTerminalOpen(db, pane)).toBe(1)
        return
      }
      vi.spyOn(rig.host.deps.journalDatabase.readers, 'point').mockResolvedValue({
        kind: 'latest-person-accepted-at',
        at: Number.MAX_SAFE_INTEGER
      })
    })
    expect(readStop(w)).toEqual({ status: 'dispatched', failure_count: 0, worker: 'stopping' })
    expect(rig.host.tabs.getSessionTabId(id)).not.toBeNull()
    expect(w.mail()).toEqual([])
    const { db } = w
    allowWorkerTerminalAutoClose(
      db,
      db.dispatches.getDispatchContextById(w.dispatch.id)!.assignee_pane_key!,
      () => null
    )
    expect(db.workerStops.beginWorkerStop(w.dispatch.id, 'restarted').disposition).toBe('stopping')
  }
)

it.each(['reassigned', 'still running in the daemon', 'being stopped again'])(
  'leaves the undecided stop of a worker %s alone',
  async (scenario) => {
    const w = await worker({ resting: true, durable: true })
    w.db.workerStops.beginWorkerStop(w.dispatch.id, 'ended-runtime')
    await restart(w, async () => {
      await reconcileLeases()
      if (scenario === 'still running in the daemon') {
        keepAgentInDaemon()
        return
      }
      // Lands while the exit proof is awaited.
      const { host } = rig
      const read = host.reads.agentRunning
      vi.spyOn(host.reads, 'agentRunning').mockImplementationOnce((key) => {
        queueMicrotask(() =>
          scenario === 'reassigned'
            ? w.reassign()
            : w.db.workerStops.beginWorkerStop(w.dispatch.id, 'restarted')
        )
        return read(key)
      })
    })
    expect(readStop(w)).toEqual({ status: 'dispatched', failure_count: 0, worker: 'stopping' })
    expect(w.mail()).toEqual([])
  }
)

it.each([
  'gap',
  'quit',
  'update',
  'paired gap',
  'paired new message',
  'new message',
  'paired quit',
  'paired update',
  'paired unanswered',
  'paired failed start',
  'unanswered',
  'accepted',
  'personal Stop',
  'prompt Cancel'
])('recovers a stopped turn once across restarts after %s', async (scenario) => {
  const paired = scenario.startsWith('paired')
  const phase = scenario.replace('paired ', '')
  const w = await worker({ paired, prompt: phase === 'prompt Cancel' })
  const old = rig.host
  const controller = new AbortController()
  const move = () => old.moveAccount({ ...w.input, signal: controller.signal })
  if (phase === 'failed start') {
    rig.failNextStart(new Error('failed start'))
    await move()
  } else if (phase === 'personal Stop') {
    expect((await w.cancel()).ok).toBe(true)
    await restart(w)
  } else if (phase === 'prompt Cancel') {
    const gate = Promise.withResolvers<boolean>()
    const closing = Promise.withResolvers<void>()
    rig.closeSession.mockImplementationOnce(() => {
      closing.resolve()
      return gate.promise
    })
    const pending = move()
    await closing.promise
    const stopped = w.cancel()
    gate.resolve(true)
    await Promise.all([pending, stopped])
    expect(w.mail()).toEqual([])
    await restart(w)
  } else if (phase === 'accepted' || phase === 'unanswered') {
    const pending = move()
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    if (phase === 'accepted') {
      await rig.settleAccepted(w.input.operationId, 'continued')
    } else {
      controller.abort()
    }
    expect((await pending).outcome).toBe(
      phase === 'accepted' ? 'continued' : 'interrupted-unconfirmed'
    )
    expect(w.mail()).toEqual([])
    expect(await restart(w)).toBe(true)
  } else {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    vi.spyOn(old, 'send').mockImplementationOnce(async () => {
      entered.resolve()
      await gate.promise
      throw new Error('crash')
    })
    const pending = move()
    await entered.promise
    if (phase === 'quit' || phase === 'update') {
      await old.flushAllStreamedEvents({ trigger: phase })
    }
    let message: string | undefined
    const inLastRun = await restart(w, async () => {
      if (phase === 'new message') {
        await rig.host.reads.revealSession(id)
        message = await rig.workingSend({
          fence: rig.store.requireWritableRecord(id).lease.runtimeFence
        })
      }
    })
    expect(inLastRun).toBe(false)
    if (message) {
      expect(w.relay()).toEqual([])
      expect(w.mail()).toEqual([])
      await rig.settleAccepted(message, 'resumed')
    }
    controller.abort()
    gate.resolve()
    await pending
  }
  const mail = () =>
    paired ? w.relay().map((row) => row.payload) : w.mail().map((row) => row.body)
  const first = mail()
  if (phase === 'accepted' || phase === 'personal Stop' || phase === 'new message') {
    expect(first).toEqual([])
  } else {
    expect(first).toHaveLength(1)
    expect(first[0]).toContain(
      phase === 'failed start' ? 'could not resume' : 'has not seen it continue'
    )
  }
  await restart(w)
  expect(mail()).toEqual(first)
  if (paired) {
    expect(w.db.remoteAttachments.getRemoteDispatchAttachment(w.dispatch.id)?.state).toBe('ready')
  } else {
    expect(w.db.dispatches.getDispatchContextById(w.dispatch.id)?.status).toBe('dispatched')
  }
})

it('relays a second interrupted turn once even if the paired worker still looks at rest', async () => {
  const w = await worker({ paired: true })
  const first = rig.host.moveAccount(w.input)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  await rig.settleRejected(w.input.operationId, 'rejected')
  await first
  expect(w.relay()).toHaveLength(1)
  const fence = rig.store.requireWritableRecord(id).lease.runtimeFence
  const send = await rig.workingSend({ fence })
  await rig.settleAccepted(send, 'next')
  await rig.journal().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'next', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'next',
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(send),
      state: 'running'
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const next = await w.snapshot()
  next.accountId = 'a'
  next.facts.selectedId = 'a'
  next.facts.availability = new Map([
    ['a', 'available'],
    ['b', 'available']
  ])
  const controller = new AbortController()
  const second = rig.host.moveAccount({
    ...next,
    beginChatWorkerMove: w.input.beginChatWorkerMove,
    hasActiveWorkerDispatch: w.input.hasActiveWorkerDispatch,
    signal: controller.signal
  })
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(4))
  controller.abort()
  expect((await second).outcome).toBe('interrupted-unconfirmed')
  expect(await restart(w)).toBe(true)
  expect(w.relay()).toHaveLength(2)
  await restart(w)
  expect(w.relay()).toHaveLength(2)
})

it('counts a chat as cut by the run that failed to continue it, and only by that run', async () => {
  let clock = HOST_TEST_NOW
  const chat = await createQueuedMessageTestRig({
    restartable: true,
    recoveryCapsule: true,
    now: () => clock,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  const launch = async (previousRunStartedAt: number, kept: string[] = []) => {
    nextRuntime()
    await chat.crashRestartHostFromDisk()
    const { cutByLastRun } = await continueStructuredAgentSessionsAtLaunch({
      restartResume: chat.host.restartResume,
      store: chat.store,
      startedAt: clock,
      previousRunStartedAt: async () => previousRunStartedAt,
      resumeWorkOnRestart: () => true,
      keptRunning: async () => new Set(kept)
    })
    return [...cutByLastRun]
  }
  try {
    const work = await chat.workingSend()
    await chat.settleAccepted(work, 'work')
    await chat.journal().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'work', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'work',
        startedAt: clock,
        userItemId: agentJournalSubmissionKey(work),
        state: 'running'
      },
      {
        fence: chat.store.requireWritableRecord(id).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    clock += 1_000
    await chat.host.flushAllStreamedEvents({ trigger: 'quit' })

    const secondRun = (clock += 1_000)
    chat.failNextStart(new Error('closed while starting'))
    await launch(HOST_TEST_NOW)
    expect(await chat.host.restartResume.listFailures()).toMatchObject([
      { recordedAt: HOST_TEST_NOW + 1_000, failedAt: secondRun }
    ])

    const thirdRun = (clock += 1_000)
    expect(await launch(secondRun, [id])).toEqual([])
    expect(await launch(secondRun)).toEqual([id])
    clock += 1_000
    expect(await launch(thirdRun)).toEqual([])
  } finally {
    await chat.dispose()
  }
})
