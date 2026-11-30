import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { setActiveSink } from '../../../observability/tracer'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { TERMINAL_IDENTITY_CHANGE } from './crew-changes'
import { readCrewApprovals } from './crew-query'
import { crewJoinFixture } from './crew-read-model-join.test-fixture'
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
  crew.rebind('term_outbound', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  let workerReads = 0
  onTestFinished(
    subscribeWorkerApprovals(
      {
        mailboxes: () => [approvalsParty],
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
      to: approvalsParty,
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
    expect(readCrewApprovals(crew.db, [approvalsParty])).toHaveLength(edge + 1)
    await Promise.resolve()
  }
  expect(workerReads).toBe(50)
  expect(builds).toBe(1)
  expect(crew.reads() - builds).toBeLessThanOrEqual(1)
  expect(crew.wake).not.toHaveBeenCalled()
})
