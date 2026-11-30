import { expect, it, onTestFinished } from 'vitest'
import type { OrchestrationCrewRow } from '../../../../shared/orchestration/orchestration-crew'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { scopedCrewChange, TERMINAL_IDENTITY_CHANGE } from './crew-changes'
import { buildCrewSnapshot } from './crew-party-snapshot'
import { readCrewApprovals } from './crew-query'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { CrewReadModel } from './crew-read-model'
import { fixture } from './crew-read-model.test-fixture'
import { readCrewRuntimeInputs } from './crew-runtime-watch'
import { subscribeWorkerApprovals } from './worker-approval-stream'

const workspace = 'folder:crew'
const terminals = [
  { tabId: 'coordinator', leafId: '00000000-0000-4000-8000-000000000001', ptyId: 'crew-a' },
  { tabId: 'peer', leafId: '00000000-0000-4000-8000-000000000002', ptyId: 'crew-b' },
  { tabId: 'worker', leafId: '00000000-0000-4000-8000-000000000003', ptyId: 'crew-w' }
]

async function runtimeCrew(binding?: 'bound' | 'retired' | 'synthetic') {
  const { db } = fixture()
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}))
  const [a, b, w] = terminals
  for (const { tabId, leafId, ptyId } of terminals) {
    registerBoundPty(runtime, ptyId, workspace, null, { tabId, leafId, incarnationId: ptyId })
  }
  if (binding === 'bound' || binding === 'retired') {
    runtime.preAllocateHandleForPty(w.ptyId)
  }
  await runtime.syncWindowGraph(1, {
    tabs: terminals.map(({ tabId, leafId }) => ({
      tabId,
      worktreeId: workspace,
      title: tabId,
      activeLeafId: leafId,
      layout: null
    })),
    leaves: terminals.map((terminal, index) => ({
      ...terminal,
      worktreeId: workspace,
      paneRuntimeId: index + 1
    }))
  })
  const pane = (terminal: (typeof terminals)[number]) => `${terminal.tabId}:${terminal.leafId}`
  const coordinator = runtime.getTerminalHandleForPaneKey(pane(a))!
  const peer = runtime.getTerminalHandleForPaneKey(pane(b))!
  const worker = runtime.getTerminalHandleForPaneKey(pane(w))!
  const process = runtime.getTerminalProcessIncarnation(worker)!
  expect(process).toBeTruthy()
  const run = db.createRun({
    objective: 'Peer work',
    coordinatorHandle: peer,
    coordinatorPaneKey: pane(b)
  })
  const task = db.createTask({ runId: run.id, taskTitle: 'Peer work', spec: 'Peer work' })
  db.updateTaskStatus(task.id, 'ready')
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: worker,
    assigneePaneKey: pane(w),
    processIncarnation: process,
    creator: { kind: 'terminal', handle: peer, paneKey: pane(b) },
    maxDepth: 10
  })
  const { runtimeId, crewRuntimeReaders, crewChanges } = runtime.getCrewReadModelHost()
  const readers = crewRuntimeReaders()
  const reads = (previous?: CrewReadDependencies, deferNames?: boolean) =>
    readCrewRuntimeInputs(readers, db, true, runtimeId, previous, deferNames)
  let readsCount = 0
  const model = new CrewReadModel(
    (previous, deferNames) => {
      readsCount++
      return reads(previous, deferNames)
    },
    (wake, _relevance, idle) => {
      const stopRuntime = binding ? crewChanges.subscribeWithIdle(wake, idle) : undefined
      const stopDb = db.crewChanges.subscribeWithIdle(wake, idle)
      return () => {
        stopRuntime?.()
        stopDb()
      }
    }
  )
  const rebind = () => {
    if (binding === 'retired') {
      runtime['invalidateAllHandlesForPty'](w.ptyId)
    }
    runtime.registerPreAllocatedHandleForPty(w.ptyId, 'term_reissued')
    expect(runtime.getTerminalHandleForPaneKey(pane(w))).toBe('term_reissued')
    expect(runtime.getTerminalProcessIncarnation('term_reissued')).toBe(process)
  }
  return {
    db,
    model,
    run,
    dispatch,
    coordinator,
    peer,
    worker,
    paneA: pane(a),
    reads,
    rebind,
    captures: () => readsCount
  }
}

it.each([
  { refreshNames: false, promoted: false },
  { refreshNames: true, promoted: false },
  { refreshNames: false, promoted: true }
])(
  'checks the original worker binding (names refresh: $refreshNames, promoted host: $promoted)',
  async ({ refreshNames, promoted }) => {
    const { db, model, dispatch, coordinator, peer, paneA, reads, rebind, captures } =
      await runtimeCrew()
    let wakes = 0
    if (promoted) {
      model.read(coordinator)
    }
    onTestFinished(model.subscribe(() => wakes++, coordinator))
    model.read(coordinator)
    expect(captures()).toBe(1)
    rebind()
    db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
    expect(wakes).toBe(0)
    if (refreshNames) {
      db.crewChanges.notify(scopedCrewChange(['names'], { paneKeys: new Set([paneA]) }))
      model.read(coordinator)
    }
    onTestFinished(model.subscribe(() => {}, peer))
    const expected = buildCrewSnapshot(peer, reads()).sections.managing
    expect(expected[0]).toMatchObject({
      task: { title: 'Peer work' },
      openTarget: { kind: 'terminal', handle: 'term_reissued' },
      sendAddress: `dispatch:${dispatch.id}`
    })
    expect(model.read(peer).sections.managing).toEqual(expected)
  }
)

it.each(['bound', 'retired', 'synthetic'] as const)(
  'updates a repeat approval read after a skipped rebind of a %s handle',
  async (binding) => {
    const { db, model, run, dispatch, coordinator, peer, worker, reads, rebind, captures } =
      await runtimeCrew(binding)
    let wakes = 0
    onTestFinished(model.subscribe(() => wakes++, coordinator))
    model.read(coordinator)

    const mailbox = `run:${run.id}`
    const targets: OrchestrationCrewRow['openTarget'][] = []
    onTestFinished(
      subscribeWorkerApprovals(
        {
          mailboxes: () => [peer, mailbox],
          approvals: (mailboxes) => readCrewApprovals(db, mailboxes),
          workers: () => model.read(peer).sections.managing,
          watch: db.crewChanges.subscribe
        },
        (frame) => {
          if (frame.type === 'approval') {
            targets.push(frame.entry.worker.openTarget)
          }
        }
      )
    )

    const ask = (approvalId: string) =>
      db.insertMessage({
        id: approvalReportId(dispatch.id, approvalId, 'open'),
        from: worker,
        to: mailbox,
        subject: 'Worker is waiting for permission',
        type: 'escalation',
        runId: run.id,
        payload: JSON.stringify({
          approval: {
            v: 1,
            approvalId,
            state: 'open',
            worker: { handle: worker, dispatchId: dispatch.id, taskId: dispatch.task_id },
            allowedActions: ['allow', 'deny'],
            summary: { title: 'Run check', detail: null, reason: null }
          }
        })
      })
    ask('first')
    await Promise.resolve()
    expect(targets).toEqual([{ kind: 'terminal', handle: worker }])
    const before = captures()
    expect(before).toBe(2)
    rebind()
    model.read(coordinator)
    expect(captures()).toBe(before)
    targets.length = 0
    ask('second')
    await Promise.resolve()

    const fresh = buildCrewSnapshot(peer, reads()).sections.managing[0]?.openTarget
    expect(fresh).toEqual({ kind: 'terminal', handle: 'term_reissued' })
    expect(wakes).toBe(0)
    expect(targets).toEqual([fresh, fresh])
    expect(captures() - before).toBe(1)
  }
)
