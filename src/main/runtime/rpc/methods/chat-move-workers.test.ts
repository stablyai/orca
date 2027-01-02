import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { cancelWorkerStartWait } from './orchestration/worker/start/readiness/worker-start-waits'
import { botChat } from './orchestration/federation/sending-bot-turn.test-fixture'
import { ensureRemoteDispatchRecord } from '../../orchestration/db/remote-owned/remote-dispatch-identity'
import { openRemoteRunLink } from '../../orchestration/db/remote-owned/remote-run-links'
import { hasRunningWorkers } from './chat-move-check'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from './orchestration/worker/release/worker-release.test-fixture'

const CHAT = '22222222-2222-4222-8222-222222222222'
const NOW = Date.parse('2027-01-02T12:00:00Z')
let fixture: WorkerReleaseFixture
let dispatchId: string

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  fixture = createWorkerReleaseFixture()
  dispatchId = (await fixture.startWorker()).dispatchId
  startedByChat()
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  fixture.db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const startedByChat = () =>
  fixture.db.db.prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ?').run(CHAT)
const agentIs = (presence: 'live' | 'exited' | 'unverifiable' | null, inFront: boolean) => {
  const { agents } = fixture.runtime.parts
  vi.spyOn(agents, 'checkTerminalAgentPresence').mockResolvedValue(presence)
  vi.mocked(agents.isTerminalRunningAgent).mockResolvedValue(inFront)
}
const holds = () =>
  hasRunningWorkers({ runtime: fixture.runtime }, [CHAT], new AbortController().signal)

// Its report would come to a computer that no longer has the bot.
it('holds a bot for a worker whose agent is there, also one that reports nothing', async () => {
  agentIs('live', false)
  expect(await holds()).toBe(true)
  agentIs(null, true)
  expect(await holds()).toBe(true)
  expect(
    await hasRunningWorkers({ runtime: fixture.runtime }, ['another'], new AbortController().signal)
  ).toBe(false)
})

// Nothing would ever end the wait.
it('lets a bot go from a worker whose agent is gone, also right after it said that it works', async () => {
  vi.spyOn(
    fixture.runtime.parts.orchestration,
    'getOrchestrationFleetAgentStatusSnapshot'
  ).mockReturnValue([
    {
      binding: {
        kind: 'worker',
        dispatchId,
        terminalHandle: 'term_worker',
        paneKey: workerPaneKey,
        processIncarnation: workerIncarnation
      },
      clock: { kind: 'observed', at: NOW },
      deliveredAt: NOW,
      activity: {
        paneKey: workerPaneKey,
        connectionId: null,
        state: 'working',
        agentType: 'codex',
        model: null,
        worktreeId: null,
        restoredUnconfirmed: false,
        providerSessionOnly: false
      }
    }
  ])
  agentIs('exited', true)
  expect(await holds()).toBe(false)
  agentIs('unverifiable', false)
  expect(await holds()).toBe(false)
})

it('lets a bot go from workers on other computers, whatever their entries say', async () => {
  agentIs('live', true)
  const { db } = fixture
  const starting = db.db.prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
  db.db
    .prepare(
      "INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint) VALUES (?, 'env-1', 'Server', 'peer-1')"
    )
    .run(dispatchId)
  db.db
    .prepare('UPDATE worker_terminal_resources SET host_scope = ? WHERE owner_dispatch_id = ?')
    .run('{"kind":"ssh","targetId":"box"}', dispatchId)
  for (const state of ['ready', 'starting']) {
    starting.run(state, dispatchId)
    expect(await holds()).toBe(false)
  }
})

it('lets a bot go from a worker that a paired server started and never reported', async () => {
  agentIs('exited', false)
  const { db, activeRunId } = fixture
  const task = db.tasks.createTask({ spec: 'there', runId: activeRunId })
  const link = openRemoteRunLink(db, activeRunId, {
    environmentId: 'env_box',
    name: 'Box',
    peerFingerprint: 'fp-host',
    homePeerFingerprint: 'fp-home',
    pairingRevision: 1
  })
  ensureRemoteDispatchRecord(db, link, { dispatchId: 'ctx_there', taskId: task.id }, undefined)
  db.db.prepare('UPDATE remote_dispatches SET creator_orca_session_id = ?').run(CHAT)
  expect(await holds()).toBe(false)
})

/** Makes the worker one in a chat, whose agent is attached, starting or neither. */
function chatWorkerIs(agent: 'live' | 'starting' | 'resting') {
  const id = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
  const handle = mintStructuredWorkerHandle()
  const { record } = botChat('Docs', id)
  const ownerObservation = {
    ...record.ownerObservation,
    claimStatus: agent === 'live' ? ('live' as const) : ('released' as const),
    deathEvidence: agent === 'resting' ? { observedAt: NOW, evictedIdle: true as const } : null
  }
  const saved = { ...record, ownerObservation }
  const store = {
    getConversation: () => saved,
    listConversations: () => [saved],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [id] }),
    isSessionTabRetired: () => false,
    isSessionInBackground: () => false
  }
  const host = {
    deps: { store },
    tabs: {
      getPersistedVisibleSessionTabIndex: store.getVisibleSessionTabIndex,
      isSessionTabVisible: () => true
    },
    hasSession: () => agent === 'live',
    reads: { agentStarting: () => agent === 'starting' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: liveness reads only these of the host.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const { db } = fixture.db
  db.prepare('UPDATE worker_dispatches SET agent_terminal_handle = ? WHERE dispatch_id = ?').run(
    handle,
    dispatchId
  )
  db.prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?').run(
    handle,
    dispatchId
  )
  db.prepare(
    'UPDATE worker_terminal_resources SET terminal_handle = ?, pane_key = ?, process_incarnation = ? WHERE owner_dispatch_id = ?'
  ).run(handle, mintStructuredWorkerPaneKey(id), structuredWorkerProcessIncarnation(id), dispatchId)
}

it('holds a bot for a worker in a chat whose agent runs or is just starting', async () => {
  chatWorkerIs('live')
  expect(await holds()).toBe(true)
  chatWorkerIs('starting')
  expect(await holds()).toBe(true)
})

// Nobody would wake it, so the wait would never end.
it('lets a bot go from a worker in a chat that was put to rest', async () => {
  chatWorkerIs('resting')
  expect(await holds()).toBe(false)
})

/** A second worker, whose start outlasts its caller, as one behind a long Setup does. */
async function startSlowWorker() {
  const { db, runtime, activeRunId, call } = fixture
  const caller = Promise.withResolvers<never>()
  vi.mocked(runtime.parts.input.waitForTerminal)
    .mockReturnValueOnce(caller.promise)
    .mockReturnValue(new Promise(() => {}))
  const task = db.tasks.createTask({ spec: 'slow', runId: activeRunId })
  const receipt = call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex'
  })
  await vi.waitFor(() => expect(runtime.parts.input.waitForTerminal).toHaveBeenCalledTimes(2))
  startedByChat()
  return { receipt, callerGivesUp: () => caller.reject(new Error('timeout')) }
}

// Its agent would come up after the bot had gone.
it('holds a bot for a worker that is still being brought up, until that ends', async () => {
  agentIs(null, false)
  expect(await holds()).toBe(false)
  const { receipt, callerGivesUp } = await startSlowWorker()
  expect(await holds()).toBe(true)
  callerGivesUp()
  const started = await receipt
  expect(started).toMatchObject({ state: 'starting' })
  expect(await holds()).toBe(true)
  cancelWorkerStartWait(isStartReceipt(started) ? started.dispatchId : '')
  expect(await holds()).toBe(false)
})

it('lets a bot go from a start that a restart broke off', async () => {
  agentIs(null, false)
  fixture.db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'starting', stage = 'awaiting_agent' WHERE dispatch_id = ?"
    )
    .run(dispatchId)
  expect(await holds()).toBe(false)
})
