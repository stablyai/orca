import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSystemBootId } from '../../../../../../system/system-boot'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  bindWorkerTerminal,
  listWorkerBoundTerminals
} from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { sweepStoppedWorkerTerminals } from '../../../../../orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { formatWorkerTerminalProcessBootStamp } from '../../../../../orchestration/terminal-authority/release/worker-terminal-boot-exit-proof'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  deferred,
  isStartReceipt,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const boundPane = 'tab_bound:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const kept = { release_state: 'retained', retained_reason: 'user_kept' }

describe('worker-release of a worker the user kept open', () => {
  let db: OrchestrationDb
  let fixture: WorkerReleaseFixture
  let runtime: WorkerReleaseFixture['runtime']

  beforeEach(async () => {
    // Writers and the exit proof read the id primed at startup.
    await readSystemBootId()
    fixture = createWorkerReleaseFixture()
    ;({ db, runtime } = fixture)
    // No listing can vouch; the boot stamp alone proves the exact process exited.
    fixture.loseWorkerTerminal(async () => {
      throw new Error('A daemon outside the inventory may still run local terminals.')
    })
    vi.spyOn(runtime, 'isLocalWorktreeProvenRemoved').mockResolvedValue(true)
  })

  afterEach(() => {
    db.close()
    vi.restoreAllMocks()
  })

  const keepOpen = (paneKey: string, keep = true) =>
    fixture.call('orchestration.workerKeepOpen', { paneKey, keep })
  const release = (dispatch: string) => fixture.call('orchestration.workerRelease', { dispatch })
  const row = (dispatchId: string) => db.getWorkerTerminalResourceByOwner(dispatchId)

  /** The user keeps the worker open; then its terminal goes and its process is provably exited. */
  async function keepThenExit(dispatchId: string): Promise<void> {
    await keepOpen(workerPaneKey)
    fixture
      .workerBoot(dispatchId)
      .set(formatWorkerTerminalProcessBootStamp('another-boot', workerIncarnation))
    fixture.goneAfterSettle()
    expect(row(dispatchId)).toMatchObject(kept)
  }

  async function startKeptExitedWorker(): Promise<string> {
    const { dispatchId } = await fixture.startSettledWorker()
    await keepThenExit(dispatchId)
    return dispatchId
  }

  function bindCreatedTerminal(dispatchId: string): void {
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation(
      (handle) =>
        ({ term_coord: coordinatorPaneKey, term_worker: workerPaneKey, term_bound: boundPane })[
          handle
        ] ?? null
    )
    bindWorkerTerminal(db, {
      dispatchId,
      terminalHandle: 'term_bound',
      paneKey: boundPane,
      role: 'created'
    })
  }

  it.each(['succeeded', 'stopped'])(
    'releases a %s worker once its process exited and its worktree was removed',
    async (state) => {
      const dispatchId = await startKeptExitedWorker()
      db.db
        .prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
        .run(state, dispatchId)

      await expect(release(dispatchId)).resolves.toMatchObject({
        state: 'released',
        processAction: 'none'
      })
      expect(row(dispatchId)?.release_state).toBe('released')
    }
  )

  it('keeps the worker, says why and skips the exit proof while its worktree may exist', async () => {
    const dispatchId = await startKeptExitedWorker()
    vi.mocked(runtime.isLocalWorktreeProvenRemoved).mockResolvedValue(false)
    const exitProof = vi.spyOn(runtime, 'inspectTerminalProcessIncarnationLiveness')

    await expect(release(dispatchId)).resolves.toMatchObject({
      state: 'retained',
      reason: 'user_kept',
      lastError: expect.stringContaining('its worktree was deleted')
    })
    expect(row(dispatchId)).toMatchObject(kept)
    expect(exitProof).not.toHaveBeenCalled()
  })

  it('keeps the worker when its worktree was removed but its exit is unproven', async () => {
    const dispatchId = await startKeptExitedWorker()
    fixture.workerBoot(dispatchId).set(null)

    await expect(release(dispatchId)).resolves.toMatchObject({
      state: 'retained',
      reason: 'user_kept'
    })
    expect(row(dispatchId)).toMatchObject(kept)
  })

  it.each([
    { kind: 'ssh', targetId: 'host-1' },
    { kind: 'wsl', hostId: 'local', distro: 'Ubuntu' }
  ])('never checks this disk for a $kind worker', async (hostScope) => {
    const dispatchId = await startKeptExitedWorker()
    db.db
      .prepare('UPDATE worker_terminal_resources SET host_scope = ? WHERE owner_dispatch_id = ?')
      .run(JSON.stringify(hostScope), dispatchId)

    await expect(release(dispatchId)).resolves.toMatchObject({
      state: 'retained',
      reason: 'user_kept'
    })
    expect(runtime.isLocalWorktreeProvenRemoved).not.toHaveBeenCalled()
  })

  it('lets a Keep open chosen during the check win', async () => {
    const dispatchId = await startKeptExitedWorker()
    const check = deferred<boolean>()
    vi.mocked(runtime.isLocalWorktreeProvenRemoved).mockReturnValue(check.promise)

    const releasing = release(dispatchId)
    await vi.waitFor(() => expect(runtime.isLocalWorktreeProvenRemoved).toHaveBeenCalled())
    await keepOpen(workerPaneKey, false)
    await keepOpen(workerPaneKey)
    check.resolve(true)

    await expect(releasing).resolves.toMatchObject({ state: 'retained', reason: 'user_kept' })
    expect(row(dispatchId)).toMatchObject(kept)
  })

  it('is released by a sweep only once the user allows auto-close', async () => {
    const dispatchId = await startKeptExitedWorker()
    // Backdated, so the sweep's age gate passes and the kept state alone must hold the row.
    const sweepBackdated = () => {
      db.db
        .prepare(
          "UPDATE worker_terminal_resources SET updated_at = datetime('now', '-1 minute') WHERE owner_dispatch_id = ?"
        )
        .run(dispatchId)
      return sweepStoppedWorkerTerminals(runtime, () => false)
    }

    await sweepBackdated()
    expect(row(dispatchId)).toMatchObject(kept)

    await keepOpen(workerPaneKey, false)
    await sweepBackdated()
    expect(row(dispatchId)?.release_state).toBe('released')
  })

  it('closes the terminals bound to the first Dispatch when a follow-up owns the worker', async () => {
    const { dispatchId: origin } = await fixture.startSettledWorker()
    bindCreatedTerminal(origin)
    const task = db.createTask({ spec: 'follow-up', runId: fixture.activeRunId })
    const started: unknown = await fixture.call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    if (!isStartReceipt(started)) {
      throw new Error('worker start returned no receipt')
    }
    const { dispatchId } = started
    db.settleWorkerReport({
      taskId: task.id,
      dispatchId,
      outcome: 'succeeded',
      result: 'follow-up succeeded'
    })
    await keepThenExit(dispatchId)

    await expect(release(dispatchId)).resolves.toMatchObject({ state: 'released' })
    expect(runtime.closeTerminal).toHaveBeenCalledWith('term_bound')
    expect(listWorkerBoundTerminals(db, origin)).toEqual([])
  })
})
