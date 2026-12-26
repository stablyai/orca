import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { readWslMoveDispatchRows } from './wsl-move-dispatch-rows'

const SESSION = testOrcaSessionId('3c8e1f27-5b4d-4a96-9d02-6f1a8e7c4b35')
const HANDLE = mintStructuredWorkerHandle()
let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined

afterEach(async () => {
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = undefined
  db = undefined
})

function readyChatWorker(database: OrchestrationDb): void {
  const run = database.runs.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)
}

it('reads a ready chat worker as stopped only once a restart left it without an agent', async () => {
  const database = new OrchestrationDb(':memory:')
  db = database
  readyChatWorker(database)
  const workers = async () =>
    (await readWslMoveDispatchRows(database)).map(({ state, chatAgent }) => ({ state, chatAgent }))
  // No chat host yet: nothing is known.
  expect(await workers()).toEqual([{ state: 'ready', chatAgent: 'running' }])

  let continues = true
  const gone = { outcome: 'pid-absent' } as const
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    probeOwner: async () => gone,
    usageLimitAutoContinue: {
      isEnabled: () => continues,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  setStructuredAgentSessionHost(rig.host)
  await rig.workingSend()
  expect(await workers()).toEqual([{ state: 'ready', chatAgent: 'running' }])

  await rig.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(rig.host)
  await rig.store.reconcileOnRestart({ probe: async () => gone, now: NOW })
  expect(await workers()).toEqual([{ state: 'ready', chatAgent: 'stopped' }])

  // Its automatic continue after a usage limit is work still to come.
  await rig.store.setSessionTabVisibility(SESSION, true)
  await appendUsageLimitedTurn((await rig.host.conversation(SESSION)).journal, {
    fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: NOW + 60_000
  })
  expect(await workers()).toEqual([{ state: 'ready', chatAgent: 'running' }])
  continues = false
  expect(await workers()).toEqual([{ state: 'ready', chatAgent: 'stopped' }])
})
