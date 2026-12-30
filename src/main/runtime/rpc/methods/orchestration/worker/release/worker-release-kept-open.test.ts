import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSystemBootId } from '../../../../../../system/system-boot'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { sweepStoppedWorkerTerminals } from '../../../../../orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { formatWorkerTerminalProcessBootStamp } from '../../../../../orchestration/terminal-authority/release/worker-terminal-boot-exit-proof'
import {
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'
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
    vi.spyOn(runtime.parts.workspaceRemoval, 'isLocalWorktreeProvenRemoved').mockResolvedValue(true)
  })

  afterEach(() => {
    db.close()
    vi.restoreAllMocks()
  })

  const keepOpen = (paneKey: string, keep = true) =>
    fixture.call('orchestration.workerKeepOpen', { paneKey, keep })
  const release = (dispatch: string) => fixture.call('orchestration.workerRelease', { dispatch })
  const row = (dispatchId: string) =>
    db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)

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

  it('does not suggest releasing an explicit keep after a late default or an older client retain', async () => {
    const { dispatchId: dispatch } = await fixture.startSettledWorker()
    const retain = (keepOpenSource?: 'default' | 'explicit') =>
      fixture.call('orchestration.workerRetain', { dispatch, keepOpenSource })
    const show = () => fixture.call('orchestration.workerShow', { dispatch })
    await retain('default')
    const manualRelease = ['orchestration', 'worker-release', '--dispatch', dispatch]
    await expect(show()).resolves.toMatchObject({
      terminalResource: { keepOpenSource: 'default', manualRelease },
      projection: { nextAction: { kind: 'none' } }
    })
    await expect(
      fixture.call('orchestration.workerAutoClose', { paneKey: workerPaneKey })
    ).resolves.toMatchObject({
      autoClose: null,
      retention: { keepOpenSource: 'default', manualRelease }
    })
    await retain('explicit')
    await retain('default')
    const explicit = await show()
    expect(explicit).toMatchObject({ terminalResource: { keepOpenSource: 'explicit' } })
    expect(explicit).not.toHaveProperty('terminalResource.manualRelease')
    await retain()
    const unknown = await show()
    expect(unknown).toMatchObject({ terminalResource: { keepOpenSource: 'unknown' } })
    expect(unknown).not.toHaveProperty('terminalResource.manualRelease')
  })

  it('keeps the worker, says why and skips the exit proof while its worktree may exist', async () => {
    const dispatchId = await startKeptExitedWorker()
    vi.mocked(runtime.parts.workspaceRemoval.isLocalWorktreeProvenRemoved).mockResolvedValue(false)
    const exitProof = vi.spyOn(runtime.parts.ptyHost, 'inspectTerminalProcessIncarnationLiveness')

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
})
