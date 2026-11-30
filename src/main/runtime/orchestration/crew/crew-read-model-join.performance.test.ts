import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { setActiveSink } from '../../../observability/tracer'
import { OrcaRuntimeService } from '../../orca-runtime'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { CrewRelevance, scopedCrewChange, TERMINAL_IDENTITY_CHANGE } from './crew-changes'
import { readCrewApprovals } from './crew-query'
import { crewJoinFixture } from './crew-read-model-join.test-fixture'
import { meterCrewSql } from './crew-recipient-sql.test-fixture'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { CrewReadModel } from './crew-read-model'
import { readCrewRuntimeInputs } from './crew-runtime-watch'
import { subscribeWorkerApprovals } from './worker-approval-stream'

// Preserve #45435's host reuse when a second chat opens beside a mounted chat.
let builds: number
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  builds = 0
  setActiveSink({
    push(record) {
      if (
        typeof record === 'object' &&
        record !== null &&
        'name' in record &&
        record.name === 'orchestration.crew.rebuild'
      ) {
        builds++
      }
    },
    flush() {},
    close() {}
  })
})
afterEach(() => {
  setActiveSink(null)
  vi.useRealTimers()
})

function mountCoordinator(assignBeforeBuild = false) {
  let reads = 0
  const crew = crewJoinFixture({ assignBeforeBuild, onRead: () => reads++ })
  const wake = vi.fn()
  const mount = () => crew.model.subscribe(wake, 'term_coord')
  const stop = mount()
  onTestFinished(stop)
  crew.model.read('term_coord')
  expect(builds).toBe(1)
  return { ...crew, wake, stop, mount, reads: () => reads }
}

it('reuses the host after an unrelated dispatch write when a party joins', () => {
  const crew = mountCoordinator()
  crew.assignInPeerRun()
  onTestFinished(crew.model.subscribe(() => {}, 'term_outbound'))
  crew.model.read('term_outbound')
  expect(builds).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('reuses the host after an unrelated rebind when a party joins', () => {
  const crew = mountCoordinator(true)
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  expect(builds).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('rebuilds once when the joining party shows the skipped dispatch', () => {
  const crew = mountCoordinator()
  crew.assignInPeerRun()
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  crew.model.read('term_peer')
  expect(builds).toBe(2)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('keeps one build and one capture across 20 returns within the host grace window', () => {
  const crew = mountCoordinator()
  let stop = crew.stop
  for (let cycle = 0; cycle < 20; cycle++) {
    stop()
    stop = crew.mount()
    crew.model.read('term_coord')
  }
  stop()
  expect(builds).toBe(1)
  expect(crew.reads()).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('reuses the host when a party hidden beside a mounted coordinator returns', () => {
  const crew = mountCoordinator()
  const stop = crew.model.subscribe(() => {}, 'term_peer')
  crew.model.read('term_peer')
  stop()
  crew.model.read('term_coord')
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  expect(builds).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('captures dependencies at most once for 50 one-shot reads of the same party', () => {
  const crew = mountCoordinator()
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  for (let read = 0; read < 50; read++) {
    crew.model.read('term_peer')
  }
  expect(builds).toBe(1)
  expect(crew.reads() - builds).toBeLessThanOrEqual(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('caps captures across 50 approvals updates delivered to an unsubscribed crew', async () => {
  const crew = mountCoordinator(true)
  const approvalsParty = 'term_peer'
  const dispatch = crew.seededDispatch!
  const mailbox = `run:${dispatch.run_id}`
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  let workerReads = 0
  onTestFinished(
    subscribeWorkerApprovals(
      {
        mailboxes: () => [approvalsParty, mailbox],
        approvals: (mailboxes) => readCrewApprovals(crew.db, mailboxes),
        workers: () => {
          workerReads++
          return crew.model.read(approvalsParty).sections.managing
        },
        watch: crew.db.crewChanges.subscribe
      },
      () => {}
    )
  )
  for (let edge = 0; edge < 50; edge++) {
    const approvalId = `prompt-${edge}`
    crew.db.insertMessage({
      id: approvalReportId(dispatch.id, approvalId, 'open'),
      from: 'term_helper',
      to: mailbox,
      subject: 'Worker is waiting for permission',
      type: 'escalation',
      runId: dispatch.run_id,
      payload: JSON.stringify({
        approval: {
          v: 1,
          approvalId,
          state: 'open',
          worker: { handle: 'term_helper', dispatchId: dispatch.id, taskId: dispatch.task_id },
          allowedActions: ['allow', 'deny'],
          summary: { title: 'Run check', detail: null, reason: null }
        }
      })
    })
    await Promise.resolve()
  }
  expect(workerReads).toBe(50)
  expect(builds).toBe(1)
  expect(crew.reads() - builds).toBeLessThanOrEqual(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it.each([100, 1_000])('copies none of %i hook statuses for clean runtime joins', (size) => {
  const { db } = crewJoinFixture()
  let statusReads = 0
  const statuses: AgentStatusIpcPayload[] = Array.from({ length: size }, (_, index) => ({
    paneKey: `unrelated:${index}`,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: Date.now()
  }))
  const runtime = new OrcaRuntimeService(null, undefined, {
    getAgentStatusSnapshot: () => {
      statusReads += statuses.length
      return statuses
    }
  })
  const readers = runtime.getCrewReadModelHost().crewRuntimeReaders()
  const reads = (previous?: CrewReadDependencies, deferNames?: boolean) =>
    readCrewRuntimeInputs(readers, db, true, runtime.runtimeId, previous, deferNames)
  const model = new CrewReadModel(reads, db.crewChanges.subscribeWithIdle)
  const wake = vi.fn()
  onTestFinished(model.subscribe(wake, 'term_coord'))
  model.read('term_coord')
  statusReads = 0
  for (let cycle = 0; cycle < 20; cycle++) {
    const stop = model.subscribe(() => {}, 'term_peer')
    model.read('term_peer')
    stop()
  }
  expect(statusReads).toBe(0)
  expect(builds).toBe(1)
  expect(wake).not.toHaveBeenCalled()
})

it.each([300, 3_000])(
  'joins an issued terminal among %i live terminals without indexing the fleet',
  async (size) => {
    const { db } = crewJoinFixture()
    const runtime = new OrcaRuntimeService()
    const workspace = 'folder:crew'
    const tabs = Array.from({ length: size }, (_, index) => {
      const tabId = `crew-${index}`
      const leafId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
      runtime.registerPty(tabId, workspace, null, { tabId, leafId, incarnationId: tabId })
      return { tabId, worktreeId: workspace, title: tabId, activeLeafId: leafId, layout: null }
    })
    await runtime.syncWindowGraph(1, {
      tabs,
      leaves: tabs.map(({ tabId, activeLeafId }, index) => ({
        worktreeId: workspace,
        tabId,
        leafId: activeLeafId,
        ptyId: tabId,
        paneRuntimeId: index + 1
      }))
    })
    const handle = (index: number) => {
      const { tabId, activeLeafId } = tabs[index]!
      return runtime.getTerminalHandleForPaneKey(`${tabId}:${activeLeafId}`)!
    }
    const coordinator = handle(0)
    const peer = handle(1)
    const rawInputs = vi.spyOn(runtime, 'createTerminalIdentityRawInputs')
    onTestFinished(() => {
      rawInputs.mockRestore()
    })
    const readers = runtime.getCrewReadModelHost().crewRuntimeReaders()
    const reads = (previous?: CrewReadDependencies, deferNames?: boolean) =>
      readCrewRuntimeInputs(readers, db, true, runtime.runtimeId, previous, deferNames)
    const model = new CrewReadModel(reads, db.crewChanges.subscribeWithIdle)
    const wake = vi.fn()
    onTestFinished(model.subscribe(wake, coordinator))
    model.read(coordinator)
    rawInputs.mockClear()
    onTestFinished(model.subscribe(() => {}, peer))
    model.read(peer)
    expect(rawInputs).toHaveBeenCalledTimes(1)
    const inputs = rawInputs.mock.results[0]?.value
    expect(inputs?.handlesSize).toBe(0)
    expect(inputs?.reverseSize).toBe(0)
    expect(builds).toBe(1)
    expect(wake).not.toHaveBeenCalled()
  }
)

it.each([100, 1_000])('does not traverse skipped party keys across %i unrelated runs', (size) => {
  const crew = mountCoordinator()
  const coordinator = 'term_unrelated'
  const coordinatorPane = 'unrelated:00000000-0000-4000-8000-000000000000'
  for (let index = 0; index < size; index++) {
    const run = crew.db.createRun({
      objective: 'Unrelated work',
      coordinatorHandle: coordinator,
      coordinatorPaneKey: coordinatorPane
    })
    const task = crew.db.createTask({ runId: run.id, spec: 'Unrelated work' })
    crew.db.updateTaskStatus(task.id, 'ready')
    crew.db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `term_unrelated_${index}`,
      assigneePaneKey: `unrelated:00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      creator: { kind: 'terminal', handle: coordinator, paneKey: coordinatorPane },
      maxDepth: 10
    })
  }
  expect(crew.wake).not.toHaveBeenCalled()
  let visits = 0
  const showsParty = CrewRelevance.prototype.showsParty
  const spy = vi.spyOn(CrewRelevance.prototype, 'showsParty').mockImplementation(function (
    this: CrewRelevance,
    parties
  ) {
    function* observed() {
      for (const party of parties) {
        visits++
        yield party
      }
    }
    return showsParty.call(this, observed())
  })
  onTestFinished(() => {
    spy.mockRestore()
  })
  crew.db.crewChanges.notify(
    scopedCrewChange(['status'], { paneKeys: new Set([crew.handles.get('term_coord')!]) })
  )
  crew.model.read('term_coord')
  expect(crew.wake).toHaveBeenCalledTimes(1)
  expect(builds).toBe(1)
  expect(visits).toBe(0)
})

it.each([2, 100, 1_000])('refills only the affected mailbox beside %i Crew streams', (size) => {
  const crew = mountCoordinator(true)
  const dispatch = crew.seededDispatch!
  const subscribePeer = () => crew.model.subscribe(() => {}, 'term_peer')
  const stopPeer = subscribePeer()
  onTestFinished(stopPeer)
  const { question } = crew.db.createQuestion({
    runId: dispatch.run_id,
    dispatchId: dispatch.id,
    askerHandle: 'term_helper',
    question: 'Use the current branch?'
  })
  crew.model.read('term_peer')
  for (let stream = 2; stream < size; stream++) {
    const party = `term_stream_${stream}`
    onTestFinished(crew.model.subscribe(() => {}, party))
    crew.model.read(party)
  }
  stopPeer()
  crew.model.read('term_coord')
  crew.wake.mockClear()
  const { executions, restore } = meterCrewSql(crew.db.db)
  onTestFinished(restore)
  expect(crew.db.closeQuestionsForDispatch(dispatch.id)).toEqual([question.message_id])
  expect(executions).toHaveLength(4)
  const mailboxQueries = () =>
    executions.filter(({ sql }) =>
      ['WITH traffic AS', 'WITH reports AS', 'CROSS JOIN messages m ON m.id = q.message_id'].some(
        (query) => sql.includes(query)
      )
    ).length
  expect(mailboxQueries()).toBe(0)
  onTestFinished(subscribePeer())
  crew.model.read('term_peer')
  expect(mailboxQueries()).toBe(3)
  crew.model.read('term_coord')
  expect(mailboxQueries()).toBe(3)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('routes question closure by the dispatch even when another party owns the affected mailbox', () => {
  const crew = mountCoordinator(true)
  const dispatch = crew.seededDispatch!
  const peerWake = vi.fn()
  onTestFinished(crew.model.subscribe(peerWake, 'term_peer'))
  const { question } = crew.db.createQuestion({
    runId: dispatch.run_id,
    dispatchId: dispatch.id,
    askerHandle: 'term_helper',
    question: 'Use the current branch?',
    to: 'term_coord'
  })
  const coordinator = crew.model.read('term_coord')
  expect(coordinator.sections.talkingWith[0]?.pendingQuestion?.preview).toBe(
    'Use the current branch?'
  )
  expect(crew.model.read('term_peer').sections.managing[0]?.sendAddress).toBe(
    `dispatch:${dispatch.id}`
  )
  crew.wake.mockClear()
  peerWake.mockClear()
  expect(crew.db.closeQuestionsForDispatch(dispatch.id)).toEqual([question.message_id])
  expect(crew.wake).not.toHaveBeenCalled()
  expect(peerWake).toHaveBeenCalledTimes(1)
})

it('rebuilds when a joined party shows the skipped pane under another tab', () => {
  const crew = crewJoinFixture()
  const wake = vi.fn()
  const leaf = '00000000-0000-4000-8000-000000000001'
  crew.handles.set('term_peer', `current-tab:${leaf}`)
  onTestFinished(crew.model.subscribe(wake, 'term_coord'))
  crew.model.read('term_coord')
  crew.db.crewChanges.notify(
    scopedCrewChange(['topology'], { parties: new Set([`past-tab:${leaf}`]) })
  )
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  expect(builds).toBe(2)
  expect(wake).not.toHaveBeenCalled()
})
