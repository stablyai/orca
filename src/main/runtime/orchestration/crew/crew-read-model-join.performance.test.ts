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

function readCoordinator(assignBeforeBuild = false, mounted = true) {
  let reads = 0
  const crew = crewJoinFixture({ assignBeforeBuild, onRead: () => reads++ })
  const wake = vi.fn()
  const mount = () => crew.model.subscribe(wake, 'term_coord')
  const stop = mounted ? mount() : () => {}
  onTestFinished(stop)
  crew.model.read('term_coord')
  expect(builds).toBe(1)
  return { ...crew, wake, stop, mount, reads: () => reads }
}

it('reuses the host after an unrelated dispatch write when a party joins', () => {
  const crew = readCoordinator()
  crew.assignInPeerRun()
  onTestFinished(crew.model.subscribe(() => {}, 'term_outbound'))
  crew.model.read('term_outbound')
  expect(builds).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('reuses the host after an unrelated rebind when a party joins', () => {
  const crew = readCoordinator(true)
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  expect(builds).toBe(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('rebuilds once when the joining party shows the skipped dispatch', () => {
  const crew = readCoordinator()
  crew.assignInPeerRun()
  onTestFinished(crew.model.subscribe(() => {}, 'term_peer'))
  crew.model.read('term_peer')
  crew.model.read('term_peer')
  expect(builds).toBe(2)
  expect(crew.wake).not.toHaveBeenCalled()
})

it('keeps one build and one capture across 20 returns within the host grace window', () => {
  const crew = readCoordinator()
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
  const crew = readCoordinator()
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
  const crew = readCoordinator()
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  for (let read = 0; read < 50; read++) {
    crew.model.read('term_peer')
  }
  expect(builds).toBe(1)
  expect(crew.reads() - builds).toBeLessThanOrEqual(1)
  expect(crew.wake).not.toHaveBeenCalled()
})

it.each([true, false])(
  'caps captures across 50 approvals updates with a mounted coordinator: %s',
  async (mounted) => {
    const crew = readCoordinator(true, mounted)
    const approvalsParty = 'term_peer'
    const dispatch = crew.seededDispatch!
    const mailbox = `run:${dispatch.run_id}`
    if (mounted) {
      crew.rebind('term_outbound', 'term_fresh')
      crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
    }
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
    expect(crew.reads() - builds).toBe(mounted ? 1 : 0)
    expect(crew.wake).not.toHaveBeenCalled()
  }
)

it.each([100, 1_000])('copies none of %i hook statuses for clean runtime joins', (size) => {
  const { db } = crewJoinFixture()
  let statusReads = 0
  const statuses: AgentStatusIpcPayload[] = Array.from({ length: size }, (_, index) => ({
    paneKey: `unrelated:${index}`,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: Date.now(),
    stateStartedAt: Date.now()
  }))
  const runtime = new OrcaRuntimeService(null, undefined, {
    getAgentStatusSnapshot: () => {
      statusReads += statuses.length
      return statuses
    }
  })
  const { runtimeId, crewRuntimeReaders } = runtime.getCrewReadModelHost()
  const readers = crewRuntimeReaders()
  const reads = (previous?: CrewReadDependencies, deferNames?: boolean) =>
    readCrewRuntimeInputs(readers, db, true, runtimeId, previous, deferNames)
  const model = new CrewReadModel(reads, (wake, _relevance, idle) =>
    db.crewChanges.subscribeWithIdle(wake, idle)
  )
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
  'reopens Crew for a worker moved among %i live terminals without indexing the fleet',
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
    const publish = (moveWorker: boolean) => {
      const currentTabs = tabs.map((tab, index) =>
        moveWorker && index === 2 ? { ...tab, tabId: 'crew-moved' } : tab
      )
      return runtime.syncWindowGraph(1, {
        tabs: currentTabs,
        leaves: currentTabs.map(({ tabId, activeLeafId }, index) => ({
          worktreeId: workspace,
          tabId,
          leafId: activeLeafId,
          ptyId: tabs[index]!.tabId,
          paneRuntimeId: index + 1
        }))
      })
    }
    await publish(false)
    const pane = (index: number) => {
      const { tabId, activeLeafId } = tabs[index]!
      return `${tabId}:${activeLeafId}`
    }
    const coordinator = runtime.getTerminalHandleForPaneKey(pane(0))!
    const peer = runtime.getTerminalHandleForPaneKey(pane(1))!
    const worker = runtime.getTerminalHandleForPaneKey(pane(2))!
    const run = db.createRun({
      objective: 'Move one worker',
      coordinatorHandle: peer,
      coordinatorPaneKey: pane(1)
    })
    const task = db.createTask({ runId: run.id, spec: 'Move one worker' })
    db.updateTaskStatus(task.id, 'ready')
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: worker,
      assigneePaneKey: pane(2),
      processIncarnation: runtime.getTerminalProcessIncarnation(worker)!,
      creator: { kind: 'terminal', handle: peer, paneKey: pane(1) },
      maxDepth: 10
    })
    const chatTask = db.createTask({
      runId: run.id,
      spec: 'Chat worker without a PTY',
      taskTitle: 'Chat worker without a PTY'
    })
    db.updateTaskStatus(chatTask.id, 'ready')
    db.createDispatchContext({
      taskId: chatTask.id,
      assigneeHandle: 'structworker_crew',
      creator: { kind: 'terminal', handle: peer, paneKey: pane(1) },
      maxDepth: 10
    })
    let leafIndexReads = 0
    const captureRaw = runtime.createTerminalIdentityRawInputs.bind(runtime)
    const rawInputs = vi
      .spyOn(runtime, 'createTerminalIdentityRawInputs')
      .mockImplementation(() => {
        const inputs = captureRaw()
        const read = inputs.leavesForId.bind(inputs)
        vi.spyOn(inputs, 'leavesForId').mockImplementation((leaf) => {
          leafIndexReads++
          return read(leaf)
        })
        return inputs
      })
    onTestFinished(() => {
      rawInputs.mockRestore()
    })
    const { runtimeId, crewRuntimeReaders } = runtime.getCrewReadModelHost()
    const readers = crewRuntimeReaders()
    const reads = (previous?: CrewReadDependencies, deferNames?: boolean) =>
      readCrewRuntimeInputs(readers, db, true, runtimeId, previous, deferNames)
    const model = new CrewReadModel(reads, (wake, _relevance, idle) =>
      db.crewChanges.subscribeWithIdle(wake, idle)
    )
    const wake = vi.fn()
    onTestFinished(model.subscribe(wake, coordinator))
    model.read(coordinator)
    await publish(true)
    expect(runtime.getTerminalHandleForPaneKey(`crew-moved:${tabs[2]!.activeLeafId}`)).toBe(worker)
    db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
    rawInputs.mockClear()
    leafIndexReads = 0
    for (let cycle = 0; cycle < 10; cycle++) {
      const stop = model.subscribe(() => {}, peer)
      const rows = model.read(peer).sections.managing
      expect(rows.map((row) => row.task?.title)).toContain('Chat worker without a PTY')
      expect(rows.find((row) => row.task?.title === 'Move one worker')?.openTarget).toEqual({
        kind: 'terminal',
        handle: worker
      })
      stop()
    }
    expect(rawInputs).toHaveBeenCalledTimes(10)
    expect(leafIndexReads).toBe(0)
    expect(rawInputs.mock.results.every(({ value }) => !value.handlesCaptured)).toBe(true)
    expect(rawInputs.mock.results.every(({ value }) => !value.reverseCaptured)).toBe(true)
    expect(builds).toBe(1)
    expect(wake).not.toHaveBeenCalled()
  }
)

it.each([100, 1_000])('does not traverse skipped party keys across %i unrelated runs', (size) => {
  const crew = readCoordinator()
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
  const crew = readCoordinator(true)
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
  const crew = readCoordinator(true)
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
