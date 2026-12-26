import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import type { PtyProcessInfo } from '../../../../../../providers/pty/process-info'
import { reconcileRequestedWorkerTerminalReleases } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-reconciliation'
import { sweepStoppedWorkerTerminals } from '../../../../../orchestration/terminal-authority/release/stopped-worker-terminal-release'
import { completeWorkerTerminalRelease } from './worker-release-completion'
import {
  createWorkerReleaseFixture,
  deferred,
  isStartReceipt,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

const workerGeneration = '11111111-1111-4111-8111-111111111111'

/** Release must act on, and report, only its own dispatch's custody of a worker terminal. */
describe('worker release stays within its own custody', () => {
  let db: OrchestrationDb
  let dbOpen = false
  let runtime: OrcaRuntimeService
  let activeRunId: string
  let fixture: WorkerReleaseFixture

  function setup(): void {
    fixture = createWorkerReleaseFixture()
    ;({ db, runtime, activeRunId } = fixture)
    dbOpen = true
  }

  afterEach(() => {
    if (dbOpen) {
      dbOpen = false
      db.close()
    }
    vi.restoreAllMocks()
  })

  const call = (name: string, params: Record<string, unknown>) => fixture.call(name, params)
  const startSettledWorker = () => fixture.startSettledWorker()
  const loseWorkerTerminal: WorkerReleaseFixture['loseWorkerTerminal'] = (listing) =>
    fixture.loseWorkerTerminal(listing)
  const goneAfterSettle = () => fixture.goneAfterSettle()

  it('blocks reassignment while closing the terminal of an abandoned worker', async () => {
    setup()
    const { dispatchId } = await fixture.startWorker()
    await call('orchestration.workerAbandon', { dispatch: dispatchId })
    const terminal = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
    const transferable = () =>
      db.terminalTransfers.findTransferableWorkerTerminalResource({
        terminalHandle: terminal.terminal_handle,
        paneKey: terminal.pane_key,
        processIncarnation: terminal.process_incarnation,
        hostScope: terminal.host_scope
      })
    expect(transferable()?.owner_dispatch_id).toBe(dispatchId)
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockImplementationOnce(async (handle) => {
      expect(transferable).toThrow(
        expect.objectContaining({ code: 'terminal_release_in_progress' })
      )
      return { handle, tabId: 'tab-worker', ptyKilled: true }
    })

    const stopped = await call('orchestration.workerStop', { dispatch: dispatchId })
    expect(stopped).toMatchObject({ state: 'abandoned', processAction: 'closed_agent_terminal' })
    expect(db.workerTerminals.getWorkerTerminalResource(terminal.id)?.release_state).toBe(
      'released'
    )
  })

  it('shares one proof between two joined releases of a finished worker; only one reports released', async () => {
    setup()
    const listing = deferred<{ processes: never[]; inProcessOwner: boolean }>()
    const proving = vi.fn(() => listing.promise)
    loseWorkerTerminal(proving)
    const { dispatchId } = await startSettledWorker()
    goneAfterSettle()

    const first = call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    const second = call('orchestration.workerRelease', { dispatch: dispatchId })
    listing.resolve({ processes: [], inProcessOwner: false })

    await expect(first).resolves.toMatchObject({ state: 'released' })
    await expect(second).resolves.toMatchObject({ state: 'already_released' })
    expect(proving).toHaveBeenCalledTimes(1)
    expect(
      vi
        .mocked(runtime.parts.mail.notifyMessageArrived)
        .mock.calls.filter(
          ([target, kind]) => target === `dispatch:${dispatchId}` && kind === 'status'
        )
    ).toHaveLength(1)
  })

  /** A new worker reuses the worker's terminal: worker-start transfers its custody. */
  async function reuseTerminal(): Promise<{ taskId: string; dispatchId: string }> {
    const task = db.tasks.createTask({ spec: 'reuses the kept terminal', runId: activeRunId })
    // The terminal resolves again for the reuse, then is gone once more.
    fixture.terminalBack()
    const started: unknown = await call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    goneAfterSettle()
    if (!isStartReceipt(started)) {
      throw new Error('worker start returned no receipt')
    }
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(started.dispatchId)).toBeDefined()
    return { taskId: task.id, dispatchId: started.dispatchId }
  }

  /** The coordinator keeps the worker, then a new worker reuses its terminal. */
  async function transferWhileProving(
    from: string
  ): Promise<{ taskId: string; dispatchId: string }> {
    await call('orchestration.workerRetain', { dispatch: from })
    return reuseTerminal()
  }

  it("never hands a successor's release the predecessor's pending proof or receipt", async () => {
    setup()
    const proofs: ReturnType<
      typeof deferred<{ processes: PtyProcessInfo[]; inProcessOwner: boolean }>
    >[] = []
    loseWorkerTerminal(() => {
      proofs.push(deferred())
      return proofs.at(-1)!.promise
    })
    const { dispatchId } = await startSettledWorker()
    goneAfterSettle()

    const release = call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() => expect(proofs).toHaveLength(1))
    const { taskId, dispatchId: successor } = await transferWhileProving(dispatchId)
    db.workerReports.settleWorkerReport({
      taskId,
      dispatchId: successor,
      outcome: 'succeeded',
      result: 'successor done'
    })
    const successorRelease = call('orchestration.workerRelease', { dispatch: successor })
    // Its own proof, not a join onto the predecessor's.
    await vi.waitFor(() => expect(proofs).toHaveLength(2))
    // The predecessor's proof answers first, and the worker is still alive.
    const alive = [{ id: 'pty-worker', incarnationId: workerGeneration, cwd: '', title: '' }]
    proofs[0]!.resolve({ processes: alive, inProcessOwner: false })
    await expect(release).resolves.toMatchObject({ dispatchId, reason: 'ownership_transferred' })
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(successor)?.release_state).toBe(
      'requested'
    )

    proofs[1]!.resolve({ processes: [], inProcessOwner: false })
    await expect(successorRelease).resolves.toMatchObject({
      dispatchId: successor,
      state: 'released'
    })
  })

  it.each(['killed', 'unconfirmed', 'unreachable'] as const)(
    'reports the Keep open that won during an automatic close (%s), and announces no release',
    async (outcome) => {
      setup()
      vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(false)
      const { dispatchId } = await startSettledWorker()
      db.db
        .prepare(
          `UPDATE worker_terminal_resources SET auto_release_at = datetime('now', '-1 minute'),
             auto_release_dispatch_id = owner_dispatch_id WHERE owner_dispatch_id = ?`
        )
        .run(dispatchId)
      expect(db.terminalAutoRelease.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
      const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
      vi.mocked(runtime.parts.tabClose.closeTerminal).mockImplementationOnce(() => closing.promise)
      const notified = vi.mocked(runtime.parts.mail.notifyMessageArrived).mock.calls.length

      const recovery = reconcileRequestedWorkerTerminalReleases(runtime)
      await vi.waitFor(() => expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledTimes(1))
      await call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
      if (outcome === 'unreachable') {
        closing.reject(new Error('Terminal endpoint not connected'))
      } else {
        closing.resolve({
          handle: 'term_worker',
          tabId: 'tab-worker',
          ptyKilled: outcome === 'killed'
        })
      }

      // Kept, not released and not release_unknown: the close already ran, and the receipt says so.
      await expect(recovery).resolves.toMatchObject({
        attempted: 1,
        released: 0,
        unknown: 0,
        pending: 0,
        retained: 1
      })
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
        ownership_state: 'owned',
        release_state: 'retained',
        retained_reason: 'user_kept'
      })
      expect(
        vi
          .mocked(runtime.parts.mail.notifyMessageArrived)
          .mock.calls.slice(notified)
          .filter(([target, kind]) => target === `dispatch:${dispatchId}` && kind === 'status')
      ).toEqual([])
      // Only the agent's own terminal closed: a release that did not land runs no bound-pane cleanup.
      expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    { toggled: true, failure: 'transient' },
    { toggled: true, failure: 'failed' },
    { toggled: false, failure: 'transient' },
    { toggled: false, failure: 'failed' }
  ] as const)(
    'answers a held automatic close that fails ($failure; Keep open, Allow Auto-Close and a fresh release joined: $toggled) from the row as it is now',
    async ({ toggled, failure }) => {
      setup()
      vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(false)
      const { dispatchId } = await startSettledWorker()
      db.db
        .prepare(
          `UPDATE worker_terminal_resources SET auto_release_at = datetime('now', '-1 minute'),
             auto_release_dispatch_id = owner_dispatch_id WHERE owner_dispatch_id = ?`
        )
        .run(dispatchId)
      expect(db.terminalAutoRelease.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
      const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
      vi.mocked(runtime.parts.tabClose.closeTerminal).mockImplementationOnce(() => closing.promise)

      const held = completeWorkerTerminalRelease({
        runtime,
        db,
        dispatchId,
        resource: db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!,
        mode: 'recovery'
      })
      await vi.waitFor(() => expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledTimes(1))
      // The close recorded where the output lives before closing.
      expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)).toBeDefined()
      let joined: Promise<unknown> = held
      if (toggled) {
        // Keep open drops that record; Allow Auto-Close and a new request then join the held close.
        await call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
        await call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: false })
        joined = call('orchestration.workerRelease', { dispatch: dispatchId })
        await vi.waitFor(() =>
          expect(
            db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state
          ).toBe('requested')
        )
        expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)).toBeUndefined()
      }
      closing.reject(
        new Error(failure === 'transient' ? 'Terminal endpoint not connected' : 'close exploded')
      )

      const expected = {
        dispatchId,
        state: failure === 'transient' ? 'release_pending' : 'release_unknown',
        processAction: 'none',
        // A dropped record shows as none; a surviving one is named.
        archive: toggled ? null : { source: 'terminal', status: 'unavailable' }
      }
      await expect(held).resolves.toMatchObject(expected)
      await expect(joined).resolves.toMatchObject(expected)
      expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId) === undefined).toBe(toggled)
      // A transient failure keeps the intent: the fresh request's, or the held close's own.
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        failure === 'failed' ? 'unknown' : toggled ? 'requested' : 'releasing'
      )
      expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledTimes(1)
      if (failure === 'transient') {
        // The pending intent is still recovery's to finish.
        await expect(reconcileRequestedWorkerTerminalReleases(runtime)).resolves.toMatchObject({
          attempted: 1,
          released: 1
        })
      }
    }
  )

  it.each(['killed', 'unconfirmed', 'failed'] as const)(
    "reports a close that lost custody (%s) as transferred, never with the successor's state or error",
    async (outcome) => {
      setup()
      vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(false)
      const { dispatchId } = await startSettledWorker()
      db.db
        .prepare(
          `UPDATE worker_terminal_resources SET auto_release_at = datetime('now', '-1 minute'),
             auto_release_dispatch_id = owner_dispatch_id WHERE owner_dispatch_id = ?`
        )
        .run(dispatchId)
      expect(db.terminalAutoRelease.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
      const closing = deferred<{ handle: string; tabId: string; ptyKilled: boolean }>()
      vi.mocked(runtime.parts.tabClose.closeTerminal).mockImplementationOnce(() => closing.promise)
      const notified = vi.mocked(runtime.parts.mail.notifyMessageArrived).mock.calls.length

      const completion = completeWorkerTerminalRelease({
        runtime,
        db,
        dispatchId,
        resource: db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!,
        mode: 'recovery'
      })
      await vi.waitFor(() => expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledTimes(1))
      // Keep open wins the row, a new worker reuses the kept terminal, and its own release goes unknown.
      await call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
      const { taskId, dispatchId: successor } = await reuseTerminal()
      db.workerReports.settleWorkerReport({
        taskId,
        dispatchId: successor,
        outcome: 'succeeded',
        result: 'done'
      })
      const resourceId = db.workerTerminals.getWorkerTerminalResourceByOwner(successor)!.id
      db.db
        .prepare(
          `UPDATE worker_terminal_resources SET release_state = 'unknown', retained_reason = NULL,
             release_error = 'successor close was not proven' WHERE id = ?`
        )
        .run(resourceId)
      const before = db.workerTerminals.getWorkerTerminalResource(resourceId)
      if (outcome === 'failed') {
        closing.reject(new Error('close exploded'))
      } else {
        closing.resolve({
          handle: 'term_worker',
          tabId: 'tab-worker',
          ptyKilled: outcome === 'killed'
        })
      }

      const receipt = await completion
      expect(receipt).toMatchObject({
        dispatchId,
        state: 'retained',
        reason: 'ownership_transferred',
        archive: null
      })
      expect(receipt.lastError).toBeUndefined()
      expect(db.workerTerminals.getWorkerTerminalResource(resourceId)).toEqual(before)
      expect(
        vi
          .mocked(runtime.parts.mail.notifyMessageArrived)
          .mock.calls.slice(notified)
          .filter(([target, kind]) => target === `dispatch:${dispatchId}` && kind === 'status')
      ).toEqual([])
    }
  )

  it.each(['leads', 'joins'] as const)(
    'charges no recovery attempt to the successor when recovery %s a release that lost custody',
    async (role) => {
      setup()
      const listing = deferred<{ processes: PtyProcessInfo[]; inProcessOwner: boolean }>()
      const proving = vi.fn(() => listing.promise)
      loseWorkerTerminal(proving)
      const { dispatchId } = await startSettledWorker()
      goneAfterSettle()
      let release: Promise<unknown> | null = null
      if (role === 'joins') {
        release = call('orchestration.workerRelease', { dispatch: dispatchId })
      } else {
        expect(db.terminalReleases.requestWorkerTerminalRelease(dispatchId).disposition).toBe(
          'requested'
        )
      }
      const recovery = reconcileRequestedWorkerTerminalReleases(runtime)
      await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
      const { dispatchId: successor } = await transferWhileProving(dispatchId)
      const before = db.workerTerminals.getWorkerTerminalResourceByOwner(successor)
      expect(before?.recovery_attempt_count).toBe(0)
      listing.resolve({ processes: [], inProcessOwner: false })

      await recovery
      await release
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(successor)).toEqual(before)
    }
  )

  it("never lets a sweep's stale item release the row a successor took over meanwhile", async () => {
    setup()
    const listing = deferred<{ processes: PtyProcessInfo[]; inProcessOwner: boolean }>()
    const proving = vi.fn(() => listing.promise)
    loseWorkerTerminal(proving)
    const { dispatchId } = await startSettledWorker()
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'stopped' WHERE dispatch_id = ?")
      .run(dispatchId)
    db.db
      .prepare(
        "UPDATE worker_terminal_resources SET updated_at = datetime('now', '-1 minute') WHERE owner_dispatch_id = ?"
      )
      .run(dispatchId)
    goneAfterSettle()

    // The sweep stages the predecessor, then waits on its census.
    const sweep = sweepStoppedWorkerTerminals(runtime, () => false)
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    const { taskId, dispatchId: successor } = await reuseTerminal()
    db.workerReports.settleWorkerReport({
      taskId,
      dispatchId: successor,
      outcome: 'succeeded',
      result: 'done'
    })
    const resourceId = db.workerTerminals.getWorkerTerminalResourceByOwner(successor)!.id
    db.terminalArchives.storeWorkerTerminalArchiveBeforeStop({
      dispatchId: successor,
      resourceId,
      kind: 'terminal_tail',
      content: '{"version":3,"fallbackReason":"session_not_reported"}',
      archiveSource: 'terminal',
      archiveStatus: 'unavailable'
    })
    const before = db.workerTerminals.getWorkerTerminalResource(resourceId)
    const archive = db.terminalArchives.getWorkerTerminalArchive(successor)
    listing.resolve({ processes: [], inProcessOwner: false })
    await sweep

    expect(db.workerTerminals.getWorkerTerminalResource(resourceId)).toEqual(before)
    expect(db.terminalArchives.getWorkerTerminalArchive(successor)).toEqual(archive)
    // The successor's own release still proves its exit and settles, as its own.
    await expect(
      call('orchestration.workerRelease', { dispatch: successor })
    ).resolves.toMatchObject({ dispatchId: successor, state: 'released' })
    expect(db.workerTerminals.getWorkerTerminalResource(resourceId)?.release_state).toBe('released')
  })
})
