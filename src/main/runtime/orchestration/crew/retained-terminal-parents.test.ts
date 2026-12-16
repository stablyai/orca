import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { AgentOrchestrationGraphRevision } from './agent-orchestration-graph-revision'
import type { FleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { RuntimeAgentOrchestrationProjection } from './runtime-agent-orchestration-projection'

const pane = 'worker:11111111-1111-4111-8111-111111111111'
const parent = 'lead:22222222-2222-4222-8222-222222222222'
const other = 'active:33333333-3333-4333-8333-333333333333'
let db: OrchestrationDb
afterEach(() => db.close())

function fixture() {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'lead',
    coordinatorHandle: 'term_lead',
    coordinatorPaneKey: parent,
    coordinatorOrcaSessionId: null
  })
  const task = db.createTask({
    runId: run.id,
    spec: 'work',
    createdByTerminalHandle: 'term_lead',
    createdByPaneKey: parent,
    createdByProcessIncarnation: 'lead:original',
    createdByRunGeneration: run.consumer_generation
  })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    assigneePaneKey: pane,
    processIncarnation: 'worker:original',
    creator: { kind: 'system' },
    maxDepth: 99
  })
  db.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: 'wt',
    terminalHandle: 'term_worker',
    paneKey: pane,
    processIncarnation: 'worker:original',
    ownership: 'external'
  })
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET status='completed', completed_at='2000-01-01 00:00:00' WHERE id=?"
    )
    .run(dispatch.id)
  const evidence: FleetAgentStatusEvidence = {
    binding: {
      kind: 'pane',
      paneKey: pane,
      terminalHandle: 'term_worker',
      processIncarnation: 'worker:original'
    },
    activity: {
      paneKey: pane,
      state: 'done',
      agentType: 'opencode',
      worktreeId: 'wt',
      connectionId: null,
      model: null,
      restoredUnconfirmed: false,
      providerSessionOnly: false
    },
    clock: { kind: 'observed', at: 1 },
    deliveredAt: 1
  }
  const identities = { worker: 'original', lead: 'original', active: 'original' }
  const panes = new Map([
    ['term_worker', pane],
    ['term_lead', parent],
    ['term_active', other]
  ])
  const projection = new RuntimeAgentOrchestrationProjection({
    getDb: () => db,
    getLeaves: () => [],
    getPtys: () => [],
    getSessionRecords: () => null,
    paneOf: () => ({ tabId: 'worker', paneKey: pane, recordedAtGraphSequence: 0 }),
    issueLeafHandle: () => '',
    issuePtyHandle: () => 'term_worker',
    makePaneKey: () => '',
    getWorktreeId: () => 'wt',
    getHandleForPaneKey: (key) => [...panes].find(([, value]) => key === value)?.[0] ?? null,
    getPaneKey: (handle) => panes.get(handle) ?? null,
    getDispatchAuthority: (handle) => {
      const id = handle === 'term_worker' ? 'worker' : handle === 'term_active' ? 'active' : 'lead'
      return {
        runtimeId: 'runtime',
        terminalHandle: handle,
        ptyId: id,
        worktreeId: 'wt',
        processIncarnation: `${id}:${identities[id]}`,
        paneKey: panes.get(handle) ?? null,
        launchTokenHash: null,
        hostScope: { kind: 'local', hostId: 'local' }
      }
    },
    getAgentStatusSnapshot: () => [evidence]
  })
  const graph = new AgentOrchestrationGraphRevision(projection, { cacheTtlMs: 0 })
  const windowRows = () => graph.since(undefined).retainedTerminalParents
  return { projection, identities, dispatch, task, run, graph, windowRows, evidence }
}

it('keeps only a display edge after the last dispatch ages out, until either process changes', () => {
  const { projection, identities, dispatch, graph, windowRows, evidence } = fixture()
  db.retainWorkerTerminalResource(dispatch.id)
  expect(projection.getForPaneKey(pane)).toBeUndefined()
  expect(windowRows()).toEqual({ [pane]: parent })
  expect(graph.since(undefined).agentOrchestrationByPaneKey).toBeUndefined()
  expect(graph.current()).toBeUndefined()
  identities.worker = 'new'
  expect(windowRows()).toBeUndefined()
  identities.worker = 'original'
  identities.lead = 'new'
  expect(windowRows()).toBeUndefined()
  identities.lead = 'original'
  const worker = {
    kind: 'worker' as const,
    paneKey: pane,
    terminalHandle: 'term_worker',
    processIncarnation: 'worker:original',
    dispatchId: dispatch.id
  }
  evidence.binding = worker
  expect(windowRows()?.[pane]).toBe(parent)
  evidence.binding = { ...worker, dispatchId: 'other' }
  expect(windowRows()).toBeUndefined()
  evidence.binding = { kind: 'unresolved', reason: 'stale_incarnation' }
  expect(windowRows()).toBeUndefined()
})

it('drops a retained edge on release and leaves current assignments alone', () => {
  const { graph, windowRows, dispatch, run } = fixture()
  const active = db.createDispatchContext({
    taskId: db.createTask({ spec: 'other', runId: run.id }).id,
    assigneeHandle: 'term_active',
    assigneePaneKey: other,
    processIncarnation: 'active:original',
    creator: { kind: 'system' },
    maxDepth: 99
  })
  const before = graph.since(undefined).agentOrchestrationByPaneKey
  expect(windowRows()?.[pane]).toBe(parent)
  expect(before?.[other]?.dispatchId).toBe(active.id)
  expect(graph.current()).toEqual({ [other]: before?.[other] })
  db.db
    .prepare(
      "UPDATE worker_terminal_resources SET release_state='requested' WHERE owner_dispatch_id=?"
    )
    .run(dispatch.id)
  expect(windowRows()).toBeUndefined()
  expect(graph.since(undefined).agentOrchestrationByPaneKey).toEqual(before)
})

it('stops projecting the former coordinator when a run changes generation', () => {
  const { graph, run } = fixture()
  const before = graph.since(undefined)
  expect(before.retainedTerminalParents?.[pane]).toBe(parent)
  const revision = before.agentOrchestrationRevision
  expect(graph.since(revision)).toEqual({ agentOrchestrationRevision: revision })
  db.db
    .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
    .run(run.id)
  expect(graph.since(revision)).toEqual({ agentOrchestrationRevision: revision + 1 })
})

it('keeps the current dispatch when the same terminal takes another task', () => {
  const { windowRows, graph, run } = fixture()
  expect(windowRows()?.[pane]).toBe(parent)
  const next = db.createDispatchContext({
    taskId: db.createTask({ spec: 'new', runId: run.id }).id,
    assigneeHandle: 'term_worker',
    assigneePaneKey: pane,
    processIncarnation: 'worker:original',
    creator: { kind: 'system' },
    maxDepth: 99
  })
  expect(windowRows()).toBeUndefined()
  expect(graph.current()?.[pane]?.dispatchId).toBe(next.id)
  expect(graph.since(undefined).agentOrchestrationByPaneKey).toEqual(graph.current())
})
