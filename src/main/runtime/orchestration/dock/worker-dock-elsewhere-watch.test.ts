import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { WorkerDockSnapshot } from '../../../../shared/orchestration/dock/worker-dock'
import type { FleetSessionObservation } from '../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type * as SessionWorkerLiveness from '../workers/lifecycle/session-worker-liveness'

const hostRef: { current: unknown } = { current: null }
const hostListeners = new Set<() => void>()
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: (listener: () => void) => {
    hostListeners.add(listener)
    return () => hostListeners.delete(listener)
  }
}))
// The host's verdict on each structured worker's session, by its terminal handle.
const sessions = new Map<string, FleetSessionObservation>()
vi.mock('../workers/lifecycle/session-worker-liveness', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionWorkerLiveness>()
  return {
    ...actual,
    createSessionWorkerLivenessReader:
      () =>
      (worker: { agentTerminalHandle: string | null }): FleetSessionObservation | undefined =>
        worker.agentTerminalHandle ? sessions.get(worker.agentTerminalHandle) : undefined
  }
})

const { OrchestrationDb } = await import('../db/orchestration-db')
const { readWorkerDock } = await import('./worker-dock-read')
const { subscribeWorkerDock } = await import('./worker-dock-stream')
const { refreshWorkerDockElsewhereActivity, workerDockElsewhereActivitySource } =
  await import('./worker-dock-elsewhere-activity')

// A hands work to B by mail; B starts the workers. A's island shows them as an Other chats row.
const A = testOrcaSessionId('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const A_LIVE = testOrcaSessionId('2b3c4d5e-6f7a-4b8c-9dae-1f2a3b4c5d6e')
const B = testOrcaSessionId('3c4d5e6f-7a8b-4c9d-aebf-2a3b4c5d6e7f')
const C = testOrcaSessionId('4d5e6f7a-8b9c-4dae-bfca-3b4c5d6e7f8a')
const DAY = 24 * 60 * 60_000

function record(sessionId: string, name?: string, clearedInto?: string): AgentSessionRecord {
  const base = {
    ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
    ...(name ? { conversationName: name } : {})
  }
  return clearedInto
    ? {
        ...base,
        conversationCommand: {
          command: 'clear',
          state: 'completed',
          replacementSessionId: clearedInto,
          operationId: `op-${sessionId}`,
          callerKey: 'caller',
          phase: 'committed'
        }
      }
    : base
}

let records = new Map<string, AgentSessionRecord>()
function installRecords(...list: AgentSessionRecord[]): void {
  records = new Map(list.map((entry) => [entry.sessionId, entry]))
  hostRef.current = {
    deps: {
      store: {
        getConversation: (sessionId: string) => {
          const found = records.get(sessionId)
          return found ? agentSessionConversationView(found) : null
        },
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
      }
    },
    hasSession: (sessionId: string) => records.has(sessionId)
  }
}

let db: InstanceType<typeof OrchestrationDb>
beforeEach(() => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  db = new OrchestrationDb(':memory:')
  installRecords(
    record(A, 'Release plan', A_LIVE),
    record(A_LIVE, 'Release plan'),
    record(B, '  Hourly release scan  '),
    record(C)
  )
})
afterEach(() => {
  db.close()
  hostRef.current = null
  sessions.clear()
  vi.useRealTimers()
})

const address = formatOrcaSessionAddress
const microtasks = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

function workerBy(creator: OrcaSessionId, createdAgo = 0): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Scan' })
  const id = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  }).dispatch.id
  if (createdAgo) {
    db.db
      .prepare(
        "UPDATE worker_dispatches SET created_at = datetime(?, 'unixepoch') WHERE dispatch_id = ?"
      )
      .run(Math.floor((Date.now() - createdAgo) / 1000), id)
  }
  return id
}
function settle(id: string, state: string, ago = 0) {
  db.db
    .prepare('UPDATE worker_dispatches SET state = ?, updated_at = ? WHERE dispatch_id = ?')
    .run(state, new Date(Date.now() - ago).toISOString(), id)
}
function handoff(from: string, to: string, extra: Record<string, unknown> = {}) {
  return db.insertMessage({ from, to, subject: 'Run the scan', type: 'handoff', ...extra })
}
const read = (party = address(A), currentOnly = true) =>
  readWorkerDock(db, { party, direction: 'around', currentOnly })
const rows = (snapshot: WorkerDockSnapshot = read()) =>
  (snapshot.elsewhere ?? []).map((row) => [row.source, row.running])

/** A pane-status runtime: with no status a refreshed ready worker reads as dead; `statuses` sets one. */
function deadRuntime() {
  const listeners = new Set<(pane: string) => void>()
  const statuses = new Map<string, unknown[]>()
  return {
    statuses,
    readAgentStatusOfPanes: (panes: string[]) => panes.flatMap((pane) => statuses.get(pane) ?? []),
    readObservedAgentStatusPaneIdentityFn: () => null,
    getAgentStatusTerminalHandleForPaneKey: () => null,
    getTerminalProcessIncarnation: () => null,
    subscribeAgentStatusRowChanges: (listener: (pane: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listeners,
    /** The pane reports fresh work, as a recovered worker's does. */
    recover(pane: string) {
      statuses.set(pane, [
        {
          paneKey: pane,
          state: 'working',
          structuredHost: 'owned',
          receivedAt: Date.now(),
          stateStartedAt: Date.now(),
          restoredUnconfirmed: false,
          providerSessionOnly: false
        }
      ])
      for (const listener of listeners) {
        listener(pane)
      }
    }
  }
}

/** A live session whose status row is in `paneKey`. */
function liveSession(paneKey: string): FleetSessionObservation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the activity refresh reads only the live session's pane key from its evidence.
  return { status: 'live', activity: { activity: { paneKey } } } as FleetSessionObservation
}

/** A ready structured worker of `creator` in `pane`, its session's verdict set by the test. */
function readyWorker(
  creator: OrcaSessionId,
  handle: string,
  createdAgo: number,
  changedAgo: number
) {
  const id = workerBy(creator, createdAgo)
  settle(id, 'ready', changedAgo)
  db.db
    .prepare('UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?')
    .run(Date.now() - changedAgo, id)
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ? WHERE id = ?')
    .run(handle, `pane_${handle}`, id)
  return id
}

const { releaseWorkerDockElsewhereActivity } = await import('./worker-dock-elsewhere-activity')
const { activityStore } = await import('./worker-dock-activity')
const { rebindRestartedWorkerTerminal } =
  await import('../db/worker-dispatch/worker-restart-resume')

/** A stand-in pane-status runtime, typed for the activity source and refresh. */
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stand-in pane-status runtime with only the members the activity refresh reads.
const asRuntime = (runtime: ReturnType<typeof deadRuntime>) => runtime as never

function openIsland(runtime = deadRuntime(), party = address(A)) {
  const seen: WorkerDockSnapshot[] = []
  const stop = subscribeWorkerDock(
    db,
    party,
    (value) => seen.push(value),
    undefined,
    true,
    true,
    workerDockElsewhereActivitySource(db, A, asRuntime(runtime))
  )
  return { seen, stop, runtime, latest: () => seen.at(-1)! }
}

/** The pane's status says the worker's turn is done. */
function doneStatus(runtime: ReturnType<typeof deadRuntime>, pane: string) {
  runtime.statuses.set(pane, [
    {
      paneKey: pane,
      state: 'done',
      structuredHost: 'owned',
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      restoredUnconfirmed: false,
      providerSessionOnly: false
    }
  ])
}

describe('counted workers an Other chats row leaves out or wakes for', () => {
  it('leaves out a worker whose turn is done, and counts it again when a new turn starts', async () => {
    handoff(address(A), address(B))
    readyWorker(B, 'structworker_done', 0, 0)
    sessions.set('structworker_done', liveSession('pane_structworker_done'))
    const runtime = deadRuntime()
    doneStatus(runtime, 'pane_structworker_done')
    await microtasks()
    const island = openIsland(runtime)
    expect(rows(island.latest())).toEqual([])
    expect(island.latest().hasUnverifiedElsewhere).toBe(true)
    runtime.recover('pane_structworker_done')
    await microtasks()
    expect(rows(island.latest())).toEqual([[B, 1]])
    island.stop()
  })

  it('re-reads when a counted worker’s aging time moves with no state change', async () => {
    handoff(address(A), address(B))
    db.db.prepare('UPDATE worker_dock_delegations SET last_at = ?').run(Date.now() - 3 * DAY)
    const worker = readyWorker(B, 'structworker_aged', 2 * DAY + 60_000, 2 * DAY)
    sessions.set('structworker_aged', { status: 'exited' })
    await microtasks()
    const island = openIsland()
    expect(rows(island.latest())).toEqual([])
    // A deleted report moves its change time forward: the worker is young again.
    db.db
      .prepare('UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?')
      .run(Date.now(), worker)
    db.crewChanges.notify(new Set(['status']))
    await microtasks()
    expect(rows(island.latest())).toEqual([[B, 1]])
    island.stop()
  })

  it('watches a resumed worker’s new pane once it moves there', async () => {
    handoff(address(A), address(B))
    db.db.prepare('UPDATE worker_dock_delegations SET last_at = ?').run(Date.now() - 3 * DAY)
    const worker = readyWorker(B, 'structworker_moved', 2 * DAY + 60_000, 2 * DAY)
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, terminal_handle,
           pane_key, process_incarnation, endpoint_incarnation)
         VALUES (?, ?, ?, 'structworker_moved', 'pane_structworker_moved', 'inc-1', 'inc-1')`
      )
      .run(`resource-${worker}`, worker, worker)
    const runtime = deadRuntime()
    await microtasks()
    const island = openIsland(runtime)
    expect(rows(island.latest())).toEqual([])
    expect(
      rebindRestartedWorkerTerminal(db, {
        dispatchId: worker,
        handle: 'structworker_resumed',
        paneKey: 'pane_structworker_resumed',
        processIncarnation: 'inc-2'
      })
    ).toBe(true)
    await microtasks()
    sessions.set('structworker_resumed', liveSession('pane_structworker_resumed'))
    runtime.recover('pane_structworker_resumed')
    await microtasks()
    expect(rows(island.latest())).toEqual([[B, 1]])
    island.stop()
  })
})

describe('the reading chat’s copy of other chats’ activity', () => {
  it('lives while an open island watches and goes when the last one closes', async () => {
    handoff(address(A), address(B))
    readyWorker(B, 'structworker_kept', 0, 0)
    await microtasks()
    const first = openIsland()
    // The same chat open as its live session: a second stream that reads as the same chat.
    const second = openIsland(first.runtime, address(A_LIVE))
    expect(activityStore(db).elsewhere.has(A)).toBe(true)
    first.stop()
    expect(activityStore(db).elsewhere.has(A)).toBe(true)
    second.stop()
    expect(activityStore(db).elsewhere.has(A)).toBe(false)
  })

  it('is not kept after a one-off read when no island watches', () => {
    handoff(address(A), address(B))
    const worker = readyWorker(B, 'structworker_once', 0, 0)
    refreshWorkerDockElsewhereActivity(db, A, new Map([[B, [worker]]]), asRuntime(deadRuntime()))
    expect(activityStore(db).elsewhere.has(A)).toBe(true)
    releaseWorkerDockElsewhereActivity(db, A)
    expect(activityStore(db).elsewhere.has(A)).toBe(false)
  })
})
