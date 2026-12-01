import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { readWorkerTerminalReleaseAttempt } from '../../../../../orchestration/db/worker-terminal/worker-terminal-release-attempt'
import { reconcileRequestedWorkerTerminalReleases } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-reconciliation'
import type { PtyProcessInfo } from '../../../../../../providers/pty/process-info'
import { completeWorkerTerminalRelease } from './worker-release-completion'
import { RpcDispatcher } from '../../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { releaseUnknownRecovery } from './worker-release-unknown-recovery'
import {
  createWorkerReleaseFixture,
  deferred,
  workerPaneKey,
  type WorkerReleaseFixture
} from './worker-release.test-fixture'

type Listing = { processes: PtyProcessInfo[]; inProcessOwner: boolean }
type Shown = Awaited<ReturnType<WorkerReleaseFixture['runtime']['showTerminal']>>
const incarnationId = '11111111-1111-4111-8111-111111111111'
const alive: Listing = {
  processes: [{ id: 'pty-worker', incarnationId, cwd: '', title: '' }],
  inProcessOwner: false
}
const exited: Listing = { processes: [], inProcessOwner: false }
const shown = { handle: 'term_worker', worktreeId: 'repo::worktree', status: 'running' }
const superseded = (dispatchId: string) =>
  `A newer release replaced this one and is pending. Inspect with: orca orchestration worker-show --dispatch ${dispatchId} --json`

/** A keep-open moves the revision: evidence taken before it never decides a newer request. */
describe('a release superseded by a keep-open', () => {
  let fixture: WorkerReleaseFixture
  let db: OrchestrationDb

  afterEach(() => {
    db.close()
    vi.restoreAllMocks()
  })

  /** A finished worker whose terminal is lost; only the first exit proof is held. */
  async function lostWorker() {
    fixture = createWorkerReleaseFixture()
    db = fixture.db
    const proof = deferred<Listing>()
    const proving = vi.fn(() =>
      proving.mock.calls.length === 1 ? proof.promise : Promise.resolve(alive)
    )
    fixture.loseWorkerTerminal(proving)
    const { dispatchId } = await fixture.startSettledWorker()
    const resourceId = db.getWorkerTerminalResourceByOwner(dispatchId)!.id
    fixture.goneAfterSettle()
    vi.mocked(fixture.runtime.closeTerminal).mockClear()
    return { dispatchId, resourceId, proof, proving }
  }

  /** worker-keep-open, then a new worker-release; the release promise is boxed so awaiting this does not wait for it. */
  async function keepOpenThenRelease(dispatchId: string) {
    await expect(
      fixture.call('orchestration.workerRetain', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'retained', reason: 'user_requested' })
    const release = fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() =>
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('requested')
    )
    return { release }
  }

  /** Holds the next observation of the worker's terminal. */
  function holdNextObservation() {
    const observed = deferred<Shown>()
    vi.mocked(fixture.runtime.showTerminal).mockImplementationOnce(() => observed.promise)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: release reads only the handle, worktree and status of a shown terminal.
    return () => observed.resolve(shown as never)
  }

  it('answers an unproven exit superseded, never unknown, and the newer request closes once after it', async () => {
    const { dispatchId, resourceId, proof, proving } = await lostWorker()
    const markUnknown = vi.spyOn(db, 'markWorkerTerminalReleaseUnknown')
    const a = fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    // Admitted at revision 0: no keep-open had happened yet.
    expect(readWorkerTerminalReleaseAttempt(db, resourceId)).toBe(0)
    fixture.terminalBack()
    const b = await keepOpenThenRelease(dispatchId)
    const observeB = holdNextObservation()

    proof.resolve(alive)

    await expect(a).resolves.toMatchObject({
      dispatchId,
      state: 'release_pending',
      processAction: 'none',
      recovery: superseded(dispatchId)
    })
    // B queued behind A rather than joining it: nothing closed while A ran.
    expect(fixture.runtime.closeTerminal).not.toHaveBeenCalled()
    observeB()
    await expect(b.release).resolves.toMatchObject({
      state: 'released',
      processAction: 'closed_agent_terminal'
    })
    expect(markUnknown).not.toHaveBeenCalled()
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledTimes(1)
    expect(proving).toHaveBeenCalledTimes(1)
  })

  it('never captures for, or commits, a request a keep-open overtook during its observation', async () => {
    fixture = createWorkerReleaseFixture()
    db = fixture.db
    const { dispatchId } = await fixture.startSettledWorker()
    vi.mocked(fixture.runtime.closeTerminal).mockClear()
    const observeA = holdNextObservation()
    const observed = vi.mocked(fixture.runtime.showTerminal).mock.calls.length
    const a = fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    // A's own observation is the held one.
    await vi.waitFor(() =>
      expect(vi.mocked(fixture.runtime.showTerminal).mock.calls.length).toBeGreaterThan(observed)
    )
    const b = await keepOpenThenRelease(dispatchId)
    const observeB = holdNextObservation()
    const captures = vi.mocked(fixture.runtime.getExactWorkerProviderSession)
    captures.mockClear()

    observeA()

    await expect(a).resolves.toMatchObject({
      state: 'release_pending',
      recovery: superseded(dispatchId)
    })
    expect(captures).not.toHaveBeenCalled()
    observeB()
    await expect(b.release).resolves.toMatchObject({ state: 'released' })
    expect(captures).toHaveBeenCalled()
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledTimes(1)
  })

  it('skips, before observing, a queued request that a later keep-open overtook', async () => {
    const { dispatchId, proof, proving } = await lostWorker()
    const a = fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    // A is inside its held exit proof before the terminal comes back.
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    fixture.terminalBack()
    const b = await keepOpenThenRelease(dispatchId)
    const c = await keepOpenThenRelease(dispatchId)
    const observations = vi.mocked(fixture.runtime.showTerminal).mock.calls.length

    proof.resolve(alive)

    await expect(a).resolves.toMatchObject({ recovery: superseded(dispatchId) })
    await expect(b.release).resolves.toMatchObject({
      state: 'release_pending',
      recovery: superseded(dispatchId)
    })
    await expect(c.release).resolves.toMatchObject({ state: 'released' })
    // One observation, the newest request's: the obsolete one exited at its start.
    expect(vi.mocked(fixture.runtime.showTerminal).mock.calls.length - observations).toBe(1)
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledTimes(1)
  })

  /** An automatic close claimed by the timer, its exit proof held, driven in `mode`. */
  async function heldAutomaticRelease(mode: 'interactive' | 'recovery') {
    const worker = await lostWorker()
    vi.spyOn(fixture.runtime, 'isWorkerAgentInTurn').mockReturnValue(false)
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET auto_release_at = datetime('now', '-1 minute'),
           auto_release_dispatch_id = owner_dispatch_id WHERE id = ?`
      )
      .run(worker.resourceId)
    expect(db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
    const release = completeWorkerTerminalRelease({
      runtime: fixture.runtime,
      db,
      dispatchId: worker.dispatchId,
      resource: db.getWorkerTerminalResource(worker.resourceId)!,
      admittedAttempt: 0,
      mode
    })
    await vi.waitFor(() => expect(worker.proving).toHaveBeenCalledTimes(1))
    return { ...worker, release }
  }

  it.each([
    ['interactive', 'armed'],
    ['recovery', 'armed'],
    ['interactive', 'suspended'],
    ['recovery', 'suspended']
  ] as const)(
    'reports Keep open then Allow Auto-Close with no new request as retained, not pending (%s, %s)',
    async (mode, deadline) => {
      const { dispatchId, resourceId, proof, release } = await heldAutomaticRelease(mode)
      await fixture.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: true })
      // A working agent suspends the countdown Allow Auto-Close restarts: no deadline is armed.
      vi.mocked(fixture.runtime.isWorkerAgentInTurn).mockReturnValue(deadline === 'suspended')
      await fixture.call('orchestration.workerKeepOpen', { paneKey: workerPaneKey, keep: false })
      const allowed = db.getWorkerTerminalResource(resourceId)
      expect(allowed).toMatchObject({ release_state: 'not_requested', recovery_attempt_count: 0 })
      expect(allowed?.auto_release_at === null).toBe(deadline === 'suspended')

      proof.resolve(alive)

      const receipt = await release
      expect(receipt).toMatchObject({ dispatchId, state: 'retained', processAction: 'none' })
      expect(receipt.reason).toBeUndefined()
      expect(receipt.recovery).toBeUndefined()
      // Neither an unknown write nor the stale recovery's count reach the re-armed row.
      expect(db.getWorkerTerminalResource(resourceId)).toEqual(allowed)
    }
  )

  it('keeps a release_unknown another writer recorded during a recovery proof', async () => {
    const { dispatchId, resourceId, proof, release } = await heldAutomaticRelease('recovery')
    db.db
      .prepare(
        "UPDATE worker_terminal_resources SET release_state = 'unknown', release_error = ? WHERE id = ?"
      )
      .run('close was not proven', resourceId)

    proof.resolve(alive)

    await expect(release).resolves.toMatchObject({
      dispatchId,
      state: 'release_unknown',
      processAction: 'none',
      lastError: 'close was not proven',
      recovery: releaseUnknownRecovery(dispatchId)
    })
  })

  it('charges a recovery a newer request overtook to nobody, before or after that request runs', async () => {
    const { dispatchId, resourceId, proof, proving } = await lostWorker()
    expect(db.requestWorkerTerminalRelease(dispatchId).disposition).toBe('requested')
    const recovery = reconcileRequestedWorkerTerminalReleases(fixture.runtime)
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    fixture.terminalBack()
    const b = await keepOpenThenRelease(dispatchId)
    const observeB = holdNextObservation()

    proof.resolve(alive)

    await expect(recovery).resolves.toMatchObject({ attempted: 1, pending: 1 })
    // B is still held: the stale recovery debited neither the count nor the timestamp of B's request.
    expect(db.getWorkerTerminalResource(resourceId)).toMatchObject({
      release_state: 'requested',
      recovery_attempt_count: 0,
      last_recovery_at: null
    })
    observeB()
    await expect(b.release).resolves.toMatchObject({ state: 'released' })
    expect(db.getWorkerTerminalResource(resourceId)?.recovery_attempt_count).toBe(0)
  })

  it('drives each backlog row as it is when reached, not as the backlog listed it', async () => {
    const { dispatchId, proof, proving } = await lostWorker()
    expect(db.requestWorkerTerminalRelease(dispatchId).disposition).toBe('requested')
    /** An automatic request on a settled Dispatch with no worker terminal of its own. */
    const otherRow = (name: string) => {
      const task = db.createTask({ spec: name, runId: fixture.activeRunId })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task.id,
        startOptions: {}
      })
      db.db
        .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
        .run(dispatch.id)
      const paneKey = `tab_${name}:${incarnationId}`
      db.db
        .prepare(
          `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id,
             terminal_handle, pane_key, ownership_state, release_state, release_requested_at,
             auto_release_at, auto_release_dispatch_id)
           VALUES (?, ?, ?, ?, ?, 'owned', 'requested', datetime('now'), datetime('now'), ?)`
        )
        .run(`resource_${name}`, dispatch.id, dispatch.id, `term_${name}`, paneKey, dispatch.id)
      return { id: `resource_${name}`, paneKey }
    }
    const reclaimed = otherRow('reclaimed')
    const kept = otherRow('kept')
    const recovery = reconcileRequestedWorkerTerminalReleases(fixture.runtime)
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    // While the first row awaits: one row is kept open, the other is kept, allowed and re-claimed.
    expect(db.keepWorkerTerminalOpen(kept.paneKey)).toBe(1)
    expect(db.keepWorkerTerminalOpen(reclaimed.paneKey)).toBe(1)
    expect(db.allowWorkerTerminalAutoClose(reclaimed.paneKey, () => 0)).toBe(1)
    expect(db.claimDueWorkerTerminalAutoReleases(Date.now())).toBe(1)
    expect(readWorkerTerminalReleaseAttempt(db, reclaimed.id)).toBe(1)
    const keptRow = db.getWorkerTerminalResource(kept.id)

    proof.resolve(exited)

    await expect(recovery).resolves.toMatchObject({ attempted: 2, released: 1, retained: 1 })
    // Admitted at its fresh revision, so its own unproven identity applies; a listed revision would not.
    expect(db.getWorkerTerminalResource(reclaimed.id)).toMatchObject({
      release_state: 'retained',
      retained_reason: 'identity_unproven',
      recovery_attempt_count: 1
    })
    // The row kept meanwhile is skipped: no observation, no write, no debit.
    expect(db.getWorkerTerminalResource(kept.id)).toEqual(keptRow)
    const shown = vi.mocked(fixture.runtime.showTerminal).mock.calls.map(([handle]) => handle)
    expect(shown).not.toContain('term_kept')
    expect(shown).not.toContain('term_reclaimed')
  })

  it('replays each admission its own receipt by request ID, live and completed, with one close', async () => {
    const { dispatchId, proof, proving } = await lostWorker()
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: ORCHESTRATION_METHODS
    })
    let calls = 0
    const release = (request: string, dispatch = dispatchId) =>
      dispatcher.dispatch({
        id: `rpc_${++calls}`,
        authToken: 'test-token',
        method: 'orchestration.workerRelease',
        params: { dispatch },
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: request
      })
    const a = release('release_a')
    // The dispatcher loads its mutation executor on first use.
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1), { timeout: 30_000 })
    const aLive = release('release_a')
    fixture.terminalBack()
    await fixture.call('orchestration.workerRetain', { dispatch: dispatchId })
    const b = release('release_b')
    await vi.waitFor(() =>
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('requested')
    )

    proof.resolve(alive)

    const first = { state: 'release_pending', recovery: superseded(dispatchId) }
    await expect(a).resolves.toMatchObject({ ok: true, result: first })
    await expect(aLive).resolves.toMatchObject({ ok: true, result: first })
    await expect(b).resolves.toMatchObject({ ok: true, result: { state: 'released' } })
    await expect(release('release_a')).resolves.toMatchObject({
      ok: true,
      result: { ...first, mutation: { requestId: 'release_a', replayed: true } }
    })
    await expect(release('release_b')).resolves.toMatchObject({
      ok: true,
      result: { state: 'released', mutation: { requestId: 'release_b', replayed: true } }
    })
    // The same request ID for another target is refused, not replayed.
    await expect(release('release_a', 'dispatch_other')).resolves.toMatchObject({ ok: false })
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledTimes(1)
    expect(proving).toHaveBeenCalledTimes(1)
  })

  it('still charges recovery for an exact exit it settles after the revision moved', async () => {
    const { dispatchId, resourceId, proof, proving } = await lostWorker()
    expect(db.requestWorkerTerminalRelease(dispatchId).disposition).toBe('requested')
    const recovery = reconcileRequestedWorkerTerminalReleases(fixture.runtime)
    await vi.waitFor(() => expect(proving).toHaveBeenCalledTimes(1))
    // Only the stored revision moves; the exact exit is final, so the winner is still charged.
    db.db
      .prepare('INSERT INTO worker_terminal_release_attempts (resource_id, attempt) VALUES (?, 1)')
      .run(resourceId)

    proof.resolve(exited)

    await expect(recovery).resolves.toMatchObject({ attempted: 1, released: 1 })
    expect(db.getWorkerTerminalResource(resourceId)).toMatchObject({
      release_state: 'released',
      recovery_attempt_count: 1
    })
  })
})
