import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { CrewReadModel } from './crew-read-model'
import { fixture } from './crew-read-model.test-fixture'
import { readCrewRuntimeInputs, type CrewRuntimeReaders } from './crew-runtime-watch'
import { subscribeCrew } from './crew-stream'
import {
  CrewChanges,
  crewChatStatusChange,
  crewStatusRowChange,
  watchHookRowsForCrews
} from './crew-changes'
import type { CrewReadDependencies } from './crew-read-dependencies'

function hookRow(paneKey: string, index: number, state: string): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evidence minting reads only these fields of a hook row.
  return {
    paneKey,
    state,
    prompt: `Task ${index}`,
    agentType: 'codex',
    connectionId: null,
    tabId: paneKey.split(':')[0],
    worktreeId: `wt-${index}`,
    receivedAt: 1_000 + index,
    stateStartedAt: 1_000 + index
  } as AgentStatusIpcPayload
}

/** A crew of 8 workers on a host with `fleet` other hook rows, read through the real runtime
 *  projection; `projected` records how many rows each status read projected. */
export function crewOnBusyHost(fleet: number) {
  const f = fixture()
  const rows = new Map<string, AgentStatusIpcPayload>()
  const pane = (kind: 'fleet' | 'w', index: number) =>
    `tab_${kind}${index}:${kind === 'w' ? 'bbbbbbbb' : 'cccccccc'}-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`
  for (let index = 0; index < fleet; index++) {
    rows.set(pane('fleet', index), hookRow(pane('fleet', index), index, 'done'))
  }
  const workers: string[] = []
  for (let index = 0; index < 8; index++) {
    f.handles.set(`term_w${index}`, pane('w', index))
    workers.push(pane('w', index))
    rows.set(pane('w', index), hookRow(pane('w', index), index, 'working'))
    f.assign(`term_w${index}`)
  }
  // Worker 3's pane broke out into a new tab: a new pane key with the same leaf.
  const brokenOut = pane('w', 3).replace('tab_w3:', 'tab_moved:')
  rows.set(brokenOut, hookRow(brokenOut, 3, 'working'))
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getWorkspaceSession: () => getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => ['local'],
      onWorkspaceSessionWritten: () => () => {}
    }),
    undefined,
    {
      getAgentStatusSnapshot: () => [...rows.values()],
      getAgentStatusSnapshotForPane: (key) => (rows.has(key) ? [rows.get(key)!] : [])
    }
  )
  runtime.setOrchestrationDb(f.db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the crew reads the runtime through these readers.
  const internals = runtime as unknown as { crewRuntimeReaders(): CrewRuntimeReaders }
  const real = internals.crewRuntimeReaders()
  const paneOf = (handle: string) => f.handles.get(handle) ?? null
  const projected: number[] = []
  const readers: CrewRuntimeReaders = {
    ...real,
    getTerminalPaneKey: paneOf,
    getLiveTerminalPaneKey: paneOf,
    getPaneKeyForTerminalHandle: paneOf,
    getTerminalHandleForPaneKey: (key) =>
      [...f.handles].find(([, value]) => value === key)?.[0] ?? null,
    getTerminalWorktreeIdForHandle: (handle) => (f.handles.has(handle) ? 'wt' : null),
    getOrchestrationFleetAgentStatusSnapshot: (context, given) => {
      const statuses = real.getOrchestrationFleetAgentStatusSnapshot(context, given)
      projected.push(statuses.length)
      return statuses
    }
  }
  const inputs = (previous?: CrewReadDependencies) =>
    readCrewRuntimeInputs(readers, f.db, true, 'test-host', previous)
  // The hook store's two notices, wired as the runtime wires them.
  const rowListeners = new Set<(mutation: { before: null; after: { paneKey: string } }) => void>()
  const clockListeners = new Set<(status: { paneKey: string }) => void>()
  const listen = <T>(set: Set<T>, listener: T) => (set.add(listener), () => set.delete(listener))
  const clocks = new CrewChanges()
  watchHookRowsForCrews(
    {
      subscribeStatusRowMutations: (listener) => listen(rowListeners, listener),
      subscribeStatusFreshness: (listener) => listen(clockListeners, listener)
    },
    f.db.crewChanges,
    clocks
  )
  const model = new CrewReadModel(inputs, (wake) => {
    const unwatch = [f.db.crewChanges.subscribe(wake), clocks.subscribe(wake)]
    return () => unwatch.forEach((stop) => stop())
  })
  const stop = subscribeCrew(
    () => model.read('term_coord'),
    (wake) => model.subscribe(wake, 'term_coord'),
    () => {},
    'summary'
  )
  const observe = async (key: string, index: number, state: string) => {
    rows.set(key, hookRow(key, index, state))
    rowListeners.forEach((listener) => listener({ before: null, after: { paneKey: key } }))
    await Promise.resolve()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the host's held statuses to compare with a full projection.
  const internalModel = model as unknown as { host: { deps: CrewReadDependencies } }
  const held = () => internalModel.host.deps.statuses
  /** One tool call per worker, and one on a pane no row shows (its wake is skipped). */
  const round = async (index: number) => {
    await observe(pane('fleet', index), index, index % 2 ? 'done' : 'working')
    for (const [worker, key] of workers.entries()) {
      await observe(key, worker, index % 2 ? 'working' : 'waiting')
    }
  }
  /** A clock refresh with no row-change notice, as a repeated wait sends. */
  const refreshSilently = (key: string, receivedAt: number) =>
    rows.set(key, { ...rows.get(key)!, receivedAt })
  /** As a repeated wait sends: the clock moves and only the freshness notice names the pane. */
  const refreshClock = (key: string, receivedAt: number) => {
    refreshSilently(key, receivedAt)
    clockListeners.forEach((listener) => listener({ paneKey: key }))
  }
  return {
    projected,
    workers,
    round,
    observeWorker: (worker: number, state: string) => observe(workers[worker], worker, state),
    /** A chat no crew shows changes its own status. */
    otherChatStatus: () => f.db.crewChanges.notify(crewChatStatusChange('unshown-chat')),
    /** The worker's hook row goes away: its shown binding changes and the host rebuilds. */
    removeWorkerRow: async (worker: number) => {
      rows.delete(workers[worker])
      f.db.crewChanges.notify(
        crewStatusRowChange({ before: { paneKey: workers[worker] }, after: null })
      )
      await Promise.resolve()
    },
    refreshSilently,
    refreshClock,
    unshownPane: pane('fleet', fleet - 1),
    brokenOut,
    held,
    fullProjection: () => inputs().statuses,
    stop
  }
}
