import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import { deleteRetiredRun } from '../maintenance/settled-run-retirement'
import { OrchestrationDb } from '../orchestration-db'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

afterEach(async () => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeBlueprint(
  overrides: Partial<OrchestrationChartBlueprint> = {}
): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: overrides.id ?? 'chart_test',
    slug: overrides.slug ?? 'review-team',
    name: overrides.name ?? 'Review Team',
    shape: overrides.shape ?? 'hierarchy',
    scope: overrides.scope ?? 'profile',
    seats: overrides.seats ?? [
      {
        id: 'lead',
        role: 'Lead Architect',
        agentId: 'codex',
        brief: 'Coordinate delivery.',
        workspaceMode: 'current',
        position: { x: 0, y: 0 }
      },
      {
        id: 'worker',
        role: 'Implementer',
        agentId: 'claude',
        brief: 'Implement assigned tasks.',
        workspaceMode: 'new-child',
        position: { x: 0, y: 140 }
      }
    ],
    edges: overrides.edges ?? [
      {
        id: 'edge_1',
        source: 'lead',
        target: 'worker',
        kind: 'manages'
      }
    ],
    updatedAt: overrides.updatedAt ?? '2026-12-08T12:00:00.000Z',
    ...(overrides.projectId ? { projectId: overrides.projectId } : {})
  }
}

it('persists profile charts across reopen and enforces unique slugs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-chart-store-'))
  tempDirs.push(dir)
  const dbPath = join(dir, 'orchestration.sqlite')

  let db = new OrchestrationDb(dbPath)
  openDbs.push(db)

  const created = db.saveProfileChart({
    ...makeBlueprint({ slug: 'feature-squad', scope: 'project', projectId: 'ignored_proj' }),
    id: ''
  })
  expect(created.id).toMatch(/^chart_[0-9a-f]{12}$/)
  expect(created.blueprint.scope).toBe('profile')
  expect(created.blueprint.projectId).toBeUndefined()

  const updated = db.saveProfileChart({
    ...created.blueprint,
    name: 'Feature Squad v2'
  })
  expect(updated.id).toBe(created.id)
  expect(updated.name).toBe('Feature Squad v2')

  expect(() =>
    db.saveProfileChart(
      makeBlueprint({ id: 'chart_other', slug: 'feature-squad', name: 'Duplicate Slug' })
    )
  ).toThrowError(expect.objectContaining({ code: 'chart_slug_conflict' }))

  db.close()
  openDbs.pop()

  db = new OrchestrationDb(dbPath)
  openDbs.push(db)

  expect(db.listProfileCharts().map((c) => c.slug)).toEqual(['feature-squad'])
  expect(db.getProfileChart({ id: created.id })?.name).toBe('Feature Squad v2')
  expect(db.getProfileChart({ slug: 'feature-squad' })?.id).toBe(created.id)
  expect(db.deleteProfileChart({ slug: 'feature-squad' })).toBe(true)
  expect(db.deleteProfileChart({ slug: 'feature-squad' })).toBe(false)
  expect(db.getProfileChart({ id: created.id })).toBeNull()

  const chartA = db.saveProfileChart(
    makeBlueprint({ id: 'review-team', slug: 'other-team', name: 'Chart A' })
  )
  const chartB = db.saveProfileChart(
    makeBlueprint({ id: 'chart_b', slug: 'review-team', name: 'Chart B' })
  )
  expect(db.getProfileChart({ slug: 'review-team' })?.id).toBe(chartB.id)
  expect(db.getProfileChart({ id: 'review-team' })?.id).toBe(chartA.id)
  expect(db.deleteProfileChart({ slug: 'review-team' })).toBe(true)
  expect(db.getProfileChart({ id: chartB.id })).toBeNull()
  expect(db.getProfileChart({ id: chartA.id })?.slug).toBe('other-team')
})

it('short-circuits with hasAnyRunBlueprintsCache and preserves presets across reset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-chart-cache-'))
  tempDirs.push(dir)
  const dbPath = join(dir, 'orchestration.sqlite')

  let db = new OrchestrationDb(dbPath)
  openDbs.push(db)

  expect(db.hasAnyRunBlueprints()).toBe(false)
  expect(db.hasAnyRunBlueprintsCache).toBe(false)

  const prepareSpy = vi.spyOn(db.db, 'prepare')
  expect(db.getRunBlueprint('run_missing')).toBeNull()
  expect(db.listChartBackedRuns()).toEqual([])
  expect(prepareSpy).not.toHaveBeenCalled()
  prepareSpy.mockRestore()

  const profile = db.saveProfileChart(makeBlueprint({ slug: 'keep-me' }))
  const run = db.createRun({
    objective: 'Ship Charts',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'pane_coord'
  })
  const blueprint = makeBlueprint({
    id: profile.id,
    slug: 'keep-me',
    name: 'Ship Charts Team',
    shape: 'pipeline',
    edges: [{ id: 'e_pipe', source: 'lead', target: 'worker', kind: 'handoff' }]
  })

  const snapshot = db.saveRunBlueprintSnapshot({
    runId: run.id,
    chartId: profile.id,
    blueprint
  })
  expect(snapshot.chartName).toBe('Ship Charts Team')
  expect(db.hasAnyRunBlueprintsCache).toBe(true)

  db.upsertSeatBinding({ runId: run.id, seatId: 'lead', status: 'running' })
  db.upsertSeatBinding({ runId: run.id, seatId: 'worker', status: 'done' })
  db.recordChartRefusal({
    runId: run.id,
    fromSeatId: 'worker',
    toSeatId: null,
    fromHandle: 'term_w1',
    toHandle: 'term_x',
    attemptedAction: 'send',
    expectedRoute: 'Report to lead',
    reason: 'Direct peer hop disallowed'
  })
  db.recordPipelineStageTransition({
    runId: run.id,
    edgeId: 'e_pipe',
    triggerDispatchId: 'disp_1',
    decision: 'advanced'
  })

  const amended = db.updateRunBlueprintSnapshot(run.id, {
    ...blueprint,
    name: 'Ship Charts Team (Amended)'
  })
  expect(amended?.chartName).toBe('Ship Charts Team (Amended)')

  const runs = db.listChartBackedRuns(10)
  expect(runs).toEqual([
    expect.objectContaining({
      runId: run.id,
      chartId: profile.id,
      chartName: 'Ship Charts Team (Amended)',
      shape: 'pipeline',
      objective: 'Ship Charts',
      activeSeatCount: 1,
      refusalCount: 1
    })
  ])

  db.close()
  openDbs.pop()
  db = new OrchestrationDb(dbPath)
  openDbs.push(db)
  expect(db.hasAnyRunBlueprints()).toBe(true)
  expect(db.getRunBlueprint(run.id)?.chartName).toBe('Ship Charts Team (Amended)')

  db.resetTasks()
  expect(db.listSeatBindings(run.id)).toEqual([])
  expect(db.getRunBlueprint(run.id)).not.toBeNull()

  db.resetAll()
  expect(db.hasAnyRunBlueprintsCache).toBeUndefined()
  expect(db.hasAnyRunBlueprints()).toBe(false)
  expect(db.getRunBlueprint(run.id)).toBeNull()
  expect(db.listChartRefusals(run.id)).toEqual([])
  expect(db.getProfileChart({ id: profile.id })?.slug).toBe('keep-me')
})

it('tracks seat identity lookups, refusals, and idempotent pipeline stage state', () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)

  db.upsertSeatBinding({
    runId: 'run_1',
    seatId: 'lead',
    taskId: 'task_1',
    dispatchId: 'disp_lead',
    agentHandle: 'term_lead',
    orcaSessionId: 'sess_lead',
    status: 'running'
  })
  db.upsertSeatBinding({
    runId: 'run_1',
    seatId: 'qa',
    status: 'waiting'
  })

  expect(db.getSeatBinding('run_1', 'lead')?.taskId).toBe('task_1')
  expect(db.listSeatBindings('run_1').map((b) => b.seatId)).toEqual(['lead', 'qa'])
  expect(db.findSeatByIdentity('run_1', { dispatchId: 'disp_lead' })?.seatId).toBe('lead')
  expect(db.findSeatByIdentity('run_1', { orcaSessionId: 'sess_lead' })?.seatId).toBe('lead')
  expect(db.findSeatByIdentity('run_1', { agentHandle: 'term_lead' })?.seatId).toBe('lead')
  expect(db.findSeatByIdentity('run_1', {})).toBeNull()

  const firstReject = db.recordPipelineStageTransition({
    runId: 'run_1',
    edgeId: 'edge_qa',
    triggerDispatchId: 'disp_round_1',
    decision: 'rejected',
    rejectCount: 1
  })
  expect(firstReject.inserted).toBe(true)
  expect(firstReject.record.decision).toBe('rejected')

  const duplicate = db.recordPipelineStageTransition({
    runId: 'run_1',
    edgeId: 'edge_qa',
    triggerDispatchId: 'disp_round_1',
    decision: 'advanced',
    rejectCount: 99
  })
  expect(duplicate.inserted).toBe(false)
  expect(duplicate.record.decision).toBe('rejected')

  const secondReject = db.recordPipelineStageTransition({
    runId: 'run_1',
    edgeId: 'edge_qa',
    triggerDispatchId: 'disp_round_2',
    decision: 'rejected',
    rejectCount: 2
  })
  expect(secondReject.inserted).toBe(true)
  expect(db.getPipelineEdgeRejectCount('run_1', 'edge_qa')).toBe(2)

  expect(db.findPipelineGateEscalation('run_1', 'edge_qa')).toBeNull()
  db.recordPipelineStageTransition({
    runId: 'run_1',
    edgeId: 'edge_qa',
    triggerDispatchId: 'disp_round_3',
    decision: 'escalated',
    rejectCount: 2,
    gateId: 'gate_qa_1'
  })
  expect(db.findPipelineGateEscalation('run_1', 'edge_qa')?.gateId).toBe('gate_qa_1')
  expect(db.getPipelineEdgeRejectCount('run_1', 'edge_qa')).toBe(2)
})

it('excludes retired runs from chart listings and removes chart child state on run retirement', () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)

  const profile = db.saveProfileChart(makeBlueprint({ id: 'prof_keep', slug: 'prof-keep' }))
  const run = db.createRun({
    objective: 'Retire Me',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({
    runId: run.id,
    chartId: profile.id,
    blueprint: makeBlueprint({ id: profile.id, slug: 'prof-keep' })
  })
  db.upsertSeatBinding({ runId: run.id, seatId: 'lead', status: 'done' })
  db.recordChartRefusal({
    runId: run.id,
    fromHandle: 'a',
    toHandle: 'b',
    attemptedAction: 'send',
    expectedRoute: 'up',
    reason: 'nope'
  })
  db.recordPipelineStageTransition({
    runId: run.id,
    edgeId: 'e1',
    triggerDispatchId: 'd1',
    decision: 'advanced'
  })
  db.db.exec(`
    UPDATE runs SET created_at = '2000-01-01 00:00:00', updated_at = '2000-01-01 00:00:00' WHERE id = '${run.id}';
    UPDATE orchestration_run_blueprints SET created_at = '2000-01-01 00:00:00' WHERE run_id = '${run.id}';
    UPDATE orchestration_seat_bindings SET updated_at = '2000-01-01 00:00:00' WHERE run_id = '${run.id}';
    UPDATE orchestration_chart_refusals SET created_at = '2000-01-01 00:00:00' WHERE run_id = '${run.id}';
    UPDATE orchestration_pipeline_stage_state SET created_at = '2000-01-01 00:00:00' WHERE run_id = '${run.id}';
  `)
  const nobodyLive = {
    isLiveHandle: () => false,
    isLivePane: () => false,
    waitedMailboxes: () => []
  }

  expect(db.listChartBackedRuns().map((r) => r.runId)).toEqual([run.id])
  expect(deleteRetiredRun(db, run.id, nobodyLive)).toBe(true)

  expect(db.listChartBackedRuns()).toEqual([])
  expect(db.listSeatBindings(run.id)).toEqual([])
  expect(db.listChartRefusals(run.id)).toEqual([])
  expect(db.getProfileChart({ id: profile.id })?.slug).toBe('prof-keep')
})
