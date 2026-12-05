import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionStopEnding } from '../../../../native-chat/agent-session-wire/termination/structured-agent-session-host-stop-event'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { AgentSessionExecutionLocation } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { structuredMailboxCustody } from '../routing/structured-session-mail-target'

// W4: restored mail after a restart, through the runtime's own database access, redrive, mail
// delivery and the real chat host. An attempt is a provider start.

const SESSION = testOrcaSessionId('5d2a8c41-7b3e-4f19-9a60-2e8d1c4b7f35')
const INACTIVITY: StructuredAgentSessionStopEnding = {
  cause: 'evict',
  resting: true,
  restMark: 'inactivity'
}

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
const handles: string[] = []
afterEach(async () => {
  handles.splice(0).forEach((handle) => structuredWorkerIdentities.forget(handle))
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = undefined
  db = undefined
})

async function chat(location?: AgentSessionExecutionLocation) {
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    ...(location ? { location } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'Ship the release',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  return { current, database, run }
}

/** A structured worker running in the chat, with an open Dispatch. */
async function worker(location?: AgentSessionExecutionLocation) {
  const { current, database, run } = await chat(location)
  const task = database.createTask({ spec: 'Tidy the notes', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  const handle = mintStructuredWorkerHandle()
  handles.push(handle)
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.markWorkerDispatchReady(dispatch.id)
  return { current, database, run, task, handle, dispatchMailbox: `dispatch:${dispatch.id}` }
}

async function stopAgent(current: QueuedMessageTestRig, ending: StructuredAgentSessionStopEnding) {
  const { host, store } = current
  await host.serialize(SESSION, () =>
    host.collaboratorsForTests().lifetime.stopAgent(SESSION, ending)
  )
  await eventually(() => expect(store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))
}

/** Orca quits and starts again, in its startup order: the database opens and repoints its mail
 *  before the chat host is installed; installing the host then redrives the restored chat mail. */
async function restartAndRedrive(
  current: QueuedMessageTestRig,
  database: OrchestrationDb,
  mail: { mailbox: string; runId: string }[],
  /** Runs after recovery classified a mailbox's chat and before its delivery reaches the send. */
  lapse?: () => Promise<void>
) {
  await current.restartHostProcess()
  setStructuredAgentSessionHost(null)
  for (const { mailbox, runId } of mail) {
    database.insertMessage({
      from: 'term_coordinator',
      to: mailbox,
      subject: 'More work',
      body: 'Also update the changelog.',
      type: 'status',
      runId
    })
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getWorkspaceSessionHostIds: () => ['local'] })
  )
  runtime.setOrchestrationDb(database)
  // The database's own restored-mail repoint runs before any chat can be resolved.
  await vi.waitFor(() => expect(runtime['mailPointerRepointScheduler']['timers'].size).toBe(0), {
    timeout: 10_000,
    interval: 50
  })
  let before = current.starts.mock.calls.length
  const notifications = runtime['orchestrationMailboxNotifications']
  const deliver = notifications.deliverRestoredForHandle.bind(notifications)
  // Recovery hands a mailbox to delivery only once it classified the chat as one to reach.
  const delivered = vi
    .spyOn(notifications, 'deliverRestoredForHandle')
    .mockImplementation(async (handle) => {
      if (lapse) {
        await lapse()
        before = current.starts.mock.calls.length
      }
      return deliver(handle)
    })
  setStructuredAgentSessionHost(current.host)
  // Its tab is open, so the chat is loaded: the worst case for a chat that must not start.
  expect(await current.host.history({ sessionId: SESSION, direction: 'tail' })).toMatchObject({
    ok: true
  })
  runtime.redriveRestoredStructuredMail()
  return {
    attempts: () => current.starts.mock.calls.length - before,
    delivered,
    /** Every restored mailbox was offered once; a wake it started may still be running. */
    offered: () =>
      vi.waitFor(
        () => {
          const redrive = runtime['restoredMailRedrive']
          expect(redrive.pending - redrive.active).toBe(0)
        },
        { timeout: 10_000, interval: 50 }
      ),
    /** Every restored mailbox was offered once and its delivery, coalescing included, finished. */
    settled: () =>
      vi.waitFor(() => expect(runtime['restoredMailRedrive'].pending).toBe(0), {
        timeout: 10_000,
        interval: 50
      }),
    stop: () => runtime.stopRestoredMailRedrive()
  }
}

it('wakes a held worker asleep for inactivity once, through its open Dispatch', async () => {
  const { current, database, run, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id }
  ])
  try {
    await eventually(() => expect(chain.attempts()).toBe(1))
    await chain.offered()
    expect(chain.attempts()).toBe(1)
  } finally {
    chain.stop()
  }
})

it('wakes a held worker asleep after its Dispatch completed, through its own handle', async () => {
  const { current, database, run, task, handle } = await worker()
  database.completeActiveDispatchesForTask(task.id)
  expect(structuredMailboxCustody(handle, database)).toMatchObject({ sessionId: SESSION })
  await stopAgent(current, INACTIVITY)
  const chain = await restartAndRedrive(current, database, [{ mailbox: handle, runId: run.id }])
  try {
    await eventually(() => expect(chain.attempts()).toBe(1))
    await chain.offered()
    expect(chain.attempts()).toBe(1)
  } finally {
    chain.stop()
  }
})

it.each([
  ['stopped for any other reason', { cause: 'evict', resting: true } as const],
  ['closed by its person', { cause: 'user-close' } as const]
])('starts no worker %s', async (_name, ending) => {
  const { current, database, run, dispatchMailbox } = await worker()
  await stopAgent(current, ending)
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id }
  ])
  try {
    await chain.settled()
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it('starts no worker Orca released while it slept', async () => {
  const { current, database, run, handle, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  database.db
    .prepare(
      "UPDATE worker_terminal_resources SET release_state = 'released', ownership_state = 'released' WHERE terminal_handle = ?"
    )
    .run(handle)
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id },
    { mailbox: handle, runId: run.id }
  ])
  try {
    await chain.settled()
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

/** Someone wakes the chat and it is then stopped for another reason: its rest's fence moved. */
async function wakeAndStopPlainly(current: QueuedMessageTestRig) {
  const { host, store } = current
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  const wake = hostTestAttachParams(fence, {
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: fence,
      payloadFingerprint: ''
    }
  })
  expect(await host.attach(QUEUED_RIG_CALLER, wake)).toMatchObject({ ok: true })
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await stopAgent(current, { cause: 'evict', resting: true })
  expect(store.getRecord(SESSION)?.restedAt).toBeDefined()
}

it('starts no worker woken since its rest: a later owner moved its fence', async () => {
  const { current, database, run, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  await wakeAndStopPlainly(current)
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id }
  ])
  try {
    await chain.settled()
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it('starts no worker whose rest lapsed after recovery chose it: the send re-checks', async () => {
  const { current, database, run, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  // Its custody holds and its mail is still owed; only the rest is no longer current.
  const chain = await restartAndRedrive(
    current,
    database,
    [{ mailbox: dispatchMailbox, runId: run.id }],
    () => wakeAndStopPlainly(current)
  )
  try {
    await chain.settled()
    expect(chain.delivered).toHaveBeenCalledTimes(1)
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it('starts no worker Orca released after recovery chose it', async () => {
  const { current, database, run, handle, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  const chain = await restartAndRedrive(
    current,
    database,
    [{ mailbox: dispatchMailbox, runId: run.id }],
    async () => {
      database.db
        .prepare(
          "UPDATE worker_terminal_resources SET release_state = 'released', ownership_state = 'released' WHERE terminal_handle = ?"
        )
        .run(handle)
    }
  )
  try {
    await chain.settled()
    expect(chain.delivered).toHaveBeenCalledTimes(1)
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it('starts no worker whose chat tab was retired while it slept', async () => {
  const { current, database, run, dispatchMailbox } = await worker()
  await stopAgent(current, INACTIVITY)
  await current.store.setSessionTabVisibility(SESSION, false)
  expect(current.store.getRecord(SESSION)?.restedAt).toBeDefined()
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id }
  ])
  try {
    await chain.settled()
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it('starts no worker whose chat runs on another host', async () => {
  const { current, database, run, dispatchMailbox } = await worker({
    ...HOST_TEST_LOCATION,
    wslDistro: 'Ubuntu'
  })
  await stopAgent(current, INACTIVITY)
  const chain = await restartAndRedrive(current, database, [
    { mailbox: dispatchMailbox, runId: run.id }
  ])
  try {
    await chain.settled()
    expect(chain.attempts()).toBe(0)
  } finally {
    chain.stop()
  }
})

it.each(['its Run', 'its session address', 'a Dispatch handed to it'])(
  'starts no chat that is not a worker through %s',
  async (kind) => {
    const { current, database } = await chat()
    const coordinated = database.createRun({
      objective: 'Coordinate from a chat',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION
    })
    const task = database.createTask({ spec: 'Review it', runId: coordinated.id })
    const dispatch = database.createDispatchContext({
      taskId: task.id,
      assigneeHandle: formatOrcaSessionAddress(SESSION),
      creator: { kind: 'system' },
      maxDepth: 10
    })
    const mailbox =
      kind === 'its Run'
        ? `run:${coordinated.id}`
        : kind === 'its session address'
          ? formatOrcaSessionAddress(SESSION)
          : `dispatch:${dispatch.id}`
    await stopAgent(current, INACTIVITY)
    // The mailbox reaches this chat, so only the wake rule keeps recovery from starting it.
    expect(structuredMailboxCustody(mailbox, database)).toMatchObject({ sessionId: SESSION })
    const chain = await restartAndRedrive(current, database, [{ mailbox, runId: coordinated.id }])
    try {
      await chain.settled()
      expect(chain.attempts()).toBe(0)
    } finally {
      chain.stop()
    }
  }
)
