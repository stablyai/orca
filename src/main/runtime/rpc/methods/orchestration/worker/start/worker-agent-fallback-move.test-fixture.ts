import { expect, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { stopReportId } from '../../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import { workerAgentFallbackHandOff } from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'

export function workerHandles(fixture: ReturnType<typeof createWorkerReleaseFixture>) {
  const { runtime } = fixture
  let seq = 0
  vi.mocked(runtime.parts.launches.createTerminal).mockImplementation(async () => {
    seq += 1
    return { handle: `term_worker_${seq}`, worktreeId: 'repo::worktree', title: 'worker' }
  })
  const pane = (handle: string) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `tab_worker_${match[1]}:bbbbbbbb-bbbb-4bbb-8bbb-${match[1].padStart(12, '0')}`
      : null
  }
  const incarnation = (handle: string) => {
    const match = /^term_worker_(\d+)$/.exec(handle)
    return match
      ? `pty-worker-${match[1]}:11111111-1111-4111-8111-${match[1].padStart(12, '0')}`
      : null
  }
  vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
    handle === 'term_coord' ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : pane(handle)
  )
  vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation(incarnation)
  vi.mocked(runtime.parts.orchestration.getOrchestrationDispatchAuthority).mockImplementation(
    (handle) => {
      const paneKey = pane(handle)
      const processIncarnation = incarnation(handle)
      return paneKey && processIncarnation
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only these authority fields.
          ({
            terminalHandle: handle,
            paneKey,
            processIncarnation,
            hostScope: { kind: 'local', hostId: 'local' }
          } as never)
        : null
    }
  )
}

export async function startWithFallback(
  fixture: ReturnType<typeof createWorkerReleaseFixture>,
  extra: Record<string, unknown>
) {
  const task = fixture.db.tasks.createTask({ spec: 'fallback task', runId: fixture.activeRunId })
  const started: unknown = await fixture.call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex',
    ...extra
  })
  if (!isStartReceipt(started)) {
    throw new Error(`expected a start receipt, got ${JSON.stringify(started)}`)
  }
  return { taskId: task.id, dispatchId: started.dispatchId }
}

export function startOptions(db: OrchestrationDb, dispatchId: string): Record<string, unknown> {
  return JSON.parse(db.workerDispatches.getWorkerDispatch(dispatchId)?.start_options ?? '{}')
}

/** A started fixture whose workers fall back to `fallbackAgents`, with report deps that move them. */
export function listedFallbackWorker(fallbackAgents: string[] = ['claude', 'gemini']) {
  const fixture = createWorkerReleaseFixture()
  workerHandles(fixture)
  const deps = {
    getDb: () => fixture.db,
    isWaitingForMail: () => false,
    notify: () => {},
    agentFallback: workerAgentFallbackHandOff(fixture.runtime)
  }
  return { fixture, deps, start: () => startWithFallback(fixture, { fallbackAgents }) }
}

/** The start options of the Dispatch a move started in place of `first`. */
export async function movedTo(
  fixture: ReturnType<typeof createWorkerReleaseFixture>,
  first: { taskId: string; dispatchId: string }
) {
  await vi.waitFor(() =>
    expect(
      fixture.db.inbox.getMessageById(stopReportId(first.dispatchId, 'agent-fallback'))
    ).toBeDefined()
  )
  const next = fixture.db.dispatches.getDispatchContext(first.taskId)!
  expect(next.retry_of_dispatch_id).toBe(first.dispatchId)
  return startOptions(fixture.db, next.id)
}
