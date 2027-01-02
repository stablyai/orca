import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureRemoteDispatchRecord } from '../../orchestration/db/remote-owned/remote-dispatch-identity'
import { openRemoteRunLink } from '../../orchestration/db/remote-owned/remote-run-links'
import { hasRunningWorkers } from './chat-move-check'
import {
  createWorkerReleaseFixture,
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
  fixture.db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(CHAT, dispatchId)
})
afterEach(() => {
  fixture.db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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
