import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { observeWorkerEnd } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'
import {
  releaseWorkerAgentFallbackMail,
  sendOwedWorkerFallbackResults,
  workerAgentFallbackHandOff
} from '../../../../../orchestration/workers/turn-stops/worker-agent-fallback-handoff'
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
    const restart = (movesOn = false) => {
      const woken = vi.fn()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its identity is read here.
      const runtime = {} as OrcaRuntimeService
      sendOwedWorkerFallbackResults(runtime, fixture.db, woken)
      const agentFallback = movesOn ? workerAgentFallbackHandOff(runtime) : undefined
      reconsiderWorkerRest(fixture.db, first.dispatchId, { ...deps, agentFallback })
      return woken
    }
    /** The worker's process exits, with `reportDeps` deciding what follows. */
    const exit = (reportDeps: Parameters<typeof observeWorkerEnd>[4] = deps) =>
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
        reportDeps
      )
    return { fixture, deps, first, target, hitLimit, exit, mail, restart }
  }

  const failMail = (fixture: Awaited<ReturnType<typeof limitedWorker>>['fixture']) =>
    vi.spyOn(fixture.db.messages, 'insertMessage').mockImplementation(() => {
      throw new Error('database is locked')
    })

  it('tells of a move cut before its result: by a started worker, or that none is known to run', async () => {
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
    // Its Dispatch is recorded before its terminal opens, so nothing shows that it runs.
    expect(started.mail()).toMatchObject([{ subject: 'Worker could not move to a fallback agent' }])
    expect(started.mail()[0]?.body).toContain(`Its start as Dispatch ${next} may still be running`)
    expect(started.restart()).not.toHaveBeenCalled()
    started.fixture.db.close()

    const running = await limitedWorker()
    const insert = failMail(running.fixture)
    vi.spyOn(running.fixture.db.fallbackResults, 'update').mockImplementation(() => {
      throw new Error('database is locked')
    })
    running.hitLimit()
    await vi.waitFor(() => expect(insert).toHaveBeenCalled())
    vi.restoreAllMocks()
    const moved = running.fixture.db.dispatches.getDispatchContext(running.first.taskId)!.id
    running.restart()
    expect(running.mail()).toMatchObject([{ subject: 'Worker moved to fallback agent claude' }])
    expect(running.mail()[0]?.body).toContain(`as Dispatch ${moved}`)
    running.fixture.db.close()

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
    const { fixture, deps, first, target, exit, mail, restart } = await limitedWorker()
    observeWorker(fixture.db, target(), { presence: 'working' }, deps)
    const insert = failMail(fixture)
    // An ended worker's own report stays owed too, and must not follow the result.
    exit()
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

  it('reads an owed result again when the restart could not, and holds the usual report until then', async () => {
    const moved = await limitedWorker()
    observeWorker(moved.fixture.db, moved.target(), { presence: 'working' }, moved.deps)
    const insert = failMail(moved.fixture)
    moved.exit()
    await vi.waitFor(() => expect(insert).toHaveBeenCalled())
    insert.mockRestore()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const failLookup = ({ fixture }: typeof moved) =>
      vi.spyOn(fixture.db.dispatches, 'getDispatchContextById').mockImplementationOnce(() => {
        throw new Error('database is locked')
      })
    failLookup(moved)
    moved.restart(true)
    expect(moved.mail()).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(moved.mail()).toMatchObject([{ subject: 'Worker moved to fallback agent claude' }])
    moved.restart(true)
    expect(moved.mail()).toHaveLength(1)
    moved.fixture.db.close()
    vi.useRealTimers()

    // Someone stopped this one, so its result is owed to nobody and its own report goes out.
    const stopped = await limitedWorker()
    observeWorker(stopped.fixture.db, stopped.target(), { presence: 'working' }, stopped.deps)
    const held = failMail(stopped.fixture)
    stopped.exit({ ...stopped.deps, agentFallback: undefined })
    held.mockRestore()
    expect(stopped.mail()).toEqual([])
    stopped.fixture.db.fallbackResults.save(stopped.first.dispatchId, {
      from: 'term_worker_1',
      fromAgent: 'codex',
      trigger: 'crashed',
      ended: true,
      cancelled: true
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    failLookup(stopped)
    stopped.restart(true)
    expect(stopped.mail()).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(stopped.mail()).toHaveLength(1))
    expect(stopped.fixture.db.fallbackResults.list()).toEqual([])
  })

  it('sends no result for a worker someone stopped during the move', async () => {
    const { fixture, first, hitLimit, mail, restart } = await limitedWorker()
    const close = vi.mocked(fixture.runtime.parts.tabClose.closeTerminal)
    close.mockClear().mockReturnValue(new Promise(() => {}))
    hitLimit()
    await vi.waitFor(() => expect(close).toHaveBeenCalled())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // The first save of the cancellation fails.
    vi.spyOn(fixture.db.fallbackResults, 'update').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    void stopWorkerAndHelpers(fixture.runtime, first.dispatchId, undefined)
    await vi.advanceTimersByTimeAsync(1_000)
    restart()
    expect(mail()).toEqual([])
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
  })

  it('never advises a restart of a worker someone stopped while its helpers could not be', async () => {
    const { fixture, first, hitLimit, mail, restart } = await limitedWorker()
    hitLimit()
    fixture.db.fallbackResults.save(first.dispatchId, {
      from: 'term_worker_1',
      fromAgent: 'codex',
      trigger: 'usage-limit',
      ended: false,
      cancelled: true,
      outcome: { kind: 'helpers', running: ['ctx_helper: unconfirmed'] }
    })
    restart()
    expect(mail()).toHaveLength(1)
    expect(mail()[0]?.body).toContain('ctx_helper: unconfirmed')
    expect(mail()[0]?.body).not.toContain('worker-start')
  })

  it('owes no result of a move that starts after a reset dropped its mail', async () => {
    const { fixture, hitLimit, mail, restart } = await limitedWorker()
    hitLimit()
    fixture.db.resets.resetMessages()
    releaseWorkerAgentFallbackMail(fixture.runtime)
    await vi.waitFor(() =>
      expect(vi.mocked(fixture.runtime.parts.launches.createTerminal)).toHaveBeenCalledTimes(2)
    )
    expect(fixture.db.fallbackResults.list()).toEqual([])
    restart()
    expect(mail()).toEqual([])
  })
})
