import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { observeWorkerEnd } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'
import { sendOwedWorkerFallbackResults } from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
import {
  observeWorker,
  reconsiderWorkerRest
} from '../../../../../orchestration/workers/turn-stops/worker-presence-report'
import { stopWorkerAndHelpers } from '../worker-stop'
import { listedFallbackWorker } from './worker-agent-fallback-move.test-fixture'

// A result lost here leaves a coordinator waiting on a stopped worker; one sent twice restarts its Task.
describe('worker fallback results across a restart', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    db?.close()
    db = null
  })

  const limitedWorker = async () => {
    const { fixture, deps, start } = listedFallbackWorker()
    db = fixture.db
    const first = await start()
    const target = () => ({
      kind: 'local' as const,
      dispatch: fixture.db.dispatches.getDispatchContextById(first.dispatchId)!
    })
    const hitLimit = () =>
      observeWorker(
        fixture.db,
        target(),
        {
          presence: 'at-rest',
          fence: 'turn-1',
          legacyStopKey: 'turn-1',
          rest: {
            from: 'term_worker_1',
            reason: 'errored',
            lastOutput: undefined,
            requestError: { text: 'Usage limit.', kind: 'usageLimitReached', facts: {} }
          }
        },
        deps
      )
    const mail = () =>
      fixture.db.db
        .prepare("SELECT subject, body FROM messages WHERE from_handle = 'term_worker_1'")
        .all()
        .map(({ subject, body }) => ({ subject: String(subject), body: String(body) }))
    /** A new runtime on the same database: sends what is owed, then decides the stored stop again. */
    const restart = () => {
      const woken = vi.fn()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its identity is read here.
      sendOwedWorkerFallbackResults({} as OrcaRuntimeService, fixture.db, woken)
      reconsiderWorkerRest(fixture.db, first.dispatchId, { ...deps, agentFallback: undefined })
      return woken
    }
    return { fixture, deps, first, target, hitLimit, mail, restart }
  }

  const failMail = (fixture: Awaited<ReturnType<typeof limitedWorker>>['fixture']) =>
    vi.spyOn(fixture.db.messages, 'insertMessage').mockImplementation(() => {
      throw new Error('database is locked')
    })

  it('tells of a move cut before its result: by the new worker, or that none started', async () => {
    const started = await limitedWorker()
    // Orca quits while the new worker's terminal opens.
    const opening = vi.mocked(started.fixture.runtime.parts.launches.createTerminal)
    opening.mockClear().mockReturnValue(new Promise(() => {}))
    started.hitLimit()
    await vi.waitFor(() => expect(opening).toHaveBeenCalled())
    const next = started.fixture.db.dispatches.getDispatchContext(started.first.taskId)!.id
    expect(next).not.toBe(started.first.dispatchId)
    expect(started.mail()).toEqual([])
    expect(started.restart()).toHaveBeenCalledTimes(1)
    expect(started.mail()).toMatchObject([{ subject: 'Worker moved to fallback agent claude' }])
    expect(started.mail()[0]?.body).toContain(`as Dispatch ${next}`)
    expect(started.restart()).not.toHaveBeenCalled()
    started.fixture.db.close()

    const stopping = await limitedWorker()
    const close = vi.mocked(stopping.fixture.runtime.parts.tabClose.closeTerminal)
    close.mockClear().mockReturnValue(new Promise(() => {}))
    stopping.hitLimit()
    await vi.waitFor(() => expect(close).toHaveBeenCalled())
    stopping.restart()
    stopping.restart()
    expect(stopping.mail()).toMatchObject([
      { subject: 'Worker could not move to a fallback agent' }
    ])
    expect(stopping.mail()[0]?.body).toContain('Orca restarted while it was moving the task')
  })

  it('retries a result whose write failed before and after the restart, and sends it once', async () => {
    const { fixture, deps, first, target, mail, restart } = await limitedWorker()
    observeWorker(fixture.db, target(), { presence: 'working' }, deps)
    const insert = failMail(fixture)
    // An ended worker's own report stays owed too, and must not follow the result.
    observeWorkerEnd(
      fixture.db,
      fixture.runtime.parts.host.getRuntimeId(),
      target().dispatch,
      {
        fence: 'pty:1',
        from: 'term_worker_1',
        error: 'The worker exited',
        options: { workerProcessExited: true, terminationReason: 'exited' },
        processExited: true,
        gone: { reason: 'exited', cause: 'its agent exited', lastOutput: undefined }
      },
      deps
    )
    await vi.waitFor(() => expect(insert).toHaveBeenCalled())
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).not.toBe(first.dispatchId)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const woken = restart()
    expect(mail()).toEqual([])
    insert.mockRestore()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mail()).toMatchObject([{ subject: 'Worker moved to fallback agent claude' }])
    expect(woken).toHaveBeenCalledTimes(1)
    restart()
    expect(mail()).toHaveLength(1)
  })

  it('sends no result for a worker someone stopped during the move', async () => {
    const { fixture, first, hitLimit, mail, restart } = await limitedWorker()
    const close = vi.mocked(fixture.runtime.parts.tabClose.closeTerminal)
    close.mockClear().mockReturnValue(new Promise(() => {}))
    hitLimit()
    await vi.waitFor(() => expect(close).toHaveBeenCalled())
    void stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
    restart()
    expect(mail()).toEqual([])
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })
})
