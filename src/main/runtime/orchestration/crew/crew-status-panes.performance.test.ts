import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { CrewReadModel } from './crew-read-model'
import { fixture } from './crew-read-model.test-fixture'
import { readCrewRuntimeInputs, type CrewRuntimeReaders } from './crew-runtime-watch'
import { subscribeCrew } from './crew-stream'
import { crewStatusRowChange } from './crew-changes'
import type { CrewReadDependencies } from './crew-read-dependencies'

const FLEET = 2_000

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

const byPane = (statuses: CrewReadDependencies['statuses']) =>
  [...statuses].sort((a, b) => a.activity.paneKey.localeCompare(b.activity.paneKey))

it(`a hook observation on one pane re-projects that pane, not all ${FLEET}, and stays current`, async () => {
  const f = fixture()
  const rows = new Map<string, AgentStatusIpcPayload>()
  const pane = (kind: 'fleet' | 'w', index: number) =>
    `tab_${kind}${index}:${kind === 'w' ? 'bbbbbbbb' : 'cccccccc'}-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`
  for (let index = 0; index < FLEET; index++) {
    rows.set(pane('fleet', index), hookRow(pane('fleet', index), index, 'done'))
  }
  const workers: string[] = []
  for (let index = 0; index < 8; index++) {
    f.handles.set(`term_w${index}`, pane('w', index))
    workers.push(pane('w', index))
    rows.set(pane('w', index), hookRow(pane('w', index), index, 'working'))
    f.assign(`term_w${index}`)
  }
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
  const model = new CrewReadModel(inputs, (wake) => f.db.crewChanges.subscribe(wake))
  const stop = subscribeCrew(
    () => model.read('term_coord'),
    (wake) => model.subscribe(wake, 'term_coord'),
    () => {},
    'summary'
  )
  const observe = async (key: string, index: number, state: string) => {
    rows.set(key, hookRow(key, index, state))
    f.db.crewChanges.notify(crewStatusRowChange({ before: null, after: { paneKey: key } }))
    await Promise.resolve()
  }
  try {
    projected.length = 0
    for (let round = 0; round < 5; round++) {
      // A pane no row shows changes too: its wake is skipped, yet the next read must see it.
      await observe(pane('fleet', round), round, round % 2 ? 'done' : 'working')
      for (const [index, key] of workers.entries()) {
        await observe(key, index, round % 2 ? 'working' : 'waiting')
      }
    }
    console.log('DBG', JSON.stringify(projected))
    expect(projected.length).toBe(5 * workers.length)
    expect(Math.max(...projected)).toBeLessThanOrEqual(2)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the host's held statuses to compare with a full projection.
    const held = (model as unknown as { host: { deps: CrewReadDependencies } }).host.deps.statuses
    expect(byPane(held)).toEqual(byPane(inputs().statuses))
  } finally {
    stop()
  }
})
