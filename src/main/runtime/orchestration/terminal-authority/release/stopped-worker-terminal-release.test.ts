import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { stopSingleWorker } from '../../../rpc/methods/orchestration/worker/stop/single-worker-stop'
import { WORKER_TERMINAL_AUTO_RELEASE_GRACE_MS } from '../../db/worker-terminal/worker-terminal-auto-release'
import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import { sweepStoppedWorkerTerminals } from './stopped-worker-terminal-release'
import { getWorkerTerminalAutoReleaseScheduler } from './worker-terminal-auto-release-scheduler'
import { reconcileRequestedWorkerTerminalReleases } from './worker-terminal-release-reconciliation'
import { deriveWorkerTerminalListState } from './worker-terminal-ownership'

let db: OrchestrationDb | undefined
const INCARNATION = '0f6e2b8c-3c1d-4a5e-9b7f-2d4c6a8e0b13'

type LiveProcessTree = {
  child: ChildProcess
  childPid: number
  descendantPid: number
}

const spawnedTrees: LiveProcessTree[] = []
const tempDirs: string[] = []

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function waitForPidExit(pid: number, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return !isPidAlive(pid)
}

async function spawnRealWorkerProcessTree(): Promise<LiveProcessTree> {
  // Spawn a detached parent process in its own process group that spawns a real descendant process.
  const script = `
    const { spawn } = require('node:child_process');
    const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
    process.stdout.write(String(descendant.pid) + '\\n');
    setInterval(() => {}, 10000);
  `
  const child = spawn(process.execPath, ['-e', script], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  const childPid = child.pid
  if (!childPid) {
    throw new Error('Failed to spawn test child process')
  }
  const descendantPid = await new Promise<number>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error('Timed out waiting for descendant pid')), 5_000)
    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      const line = buffer.split('\n')[0]?.trim()
      if (line && /^\d+$/.test(line)) {
        clearTimeout(timer)
        resolve(Number(line))
      }
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Test child exited early with code ${String(code)}`))
    })
  })
  const tree: LiveProcessTree = { child, childPid, descendantPid }
  spawnedTrees.push(tree)
  return tree
}

async function terminateProcessTreeAndVerify(tree: LiveProcessTree): Promise<boolean> {
  try {
    process.kill(-tree.childPid, 'SIGTERM')
  } catch {
    // Process group may already have exited.
  }
  const [childDead, descendantDead] = await Promise.all([
    waitForPidExit(tree.childPid, 1_500),
    waitForPidExit(tree.descendantPid, 1_500)
  ])
  if (childDead && descendantDead) {
    return true
  }
  try {
    process.kill(-tree.childPid, 'SIGKILL')
  } catch {
    // Ignore ESRCH.
  }
  try {
    process.kill(tree.descendantPid, 'SIGKILL')
  } catch {
    // Ignore ESRCH.
  }
  const [childKilled, descendantKilled] = await Promise.all([
    waitForPidExit(tree.childPid, 1_500),
    waitForPidExit(tree.descendantPid, 1_500)
  ])
  return childKilled && descendantKilled
}

afterEach(async () => {
  db?.close()
  db = undefined
  vi.restoreAllMocks()
  while (spawnedTrees.length > 0) {
    const tree = spawnedTrees.pop()!
    try {
      process.kill(-tree.childPid, 'SIGKILL')
    } catch {
      // Ignore ESRCH.
    }
    try {
      process.kill(tree.descendantPid, 'SIGKILL')
    } catch {
      // Ignore ESRCH.
    }
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** A stopped worker whose row an older build left owned and never requested. */
function leftOwnedStoppedWorker(d: OrchestrationDb, name: string): string {
  const task = d.createTask({ runId: 'run_legacy_local', spec: name })
  const started = d.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  d.prepareStartingWorkerAuthority({
    dispatchId: started.dispatch.id,
    handle: `term_${name}`,
    paneKey: `tab_${name}:leaf_${name}`,
    processIncarnation: `pty-${name}:${INCARNATION}`,
    worktreeId: 'repo::worktree',
    setupState: 'not_applicable',
    terminalOwnership: 'created',
    effects: []
  })
  d.markWorkerDispatchReady(started.dispatch.id)
  d.beginWorkerStop(started.dispatch.id, 'runtime_test')
  d.settleWorkerStop(started.dispatch.id)
  d.db
    .prepare(
      `UPDATE worker_terminal_resources SET ownership_state = 'owned', release_state = 'not_requested',
         release_completed_at = NULL, updated_at = datetime('now', '-1 minute')
       WHERE owner_dispatch_id = ?`
    )
    .run(started.dispatch.id)
  return started.dispatch.id
}

function fakeRuntime(
  d: OrchestrationDb,
  verdicts: Record<string, 'live' | 'exited' | 'unverifiable'>
): WorkerTerminalReleaseRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these three members.
  return {
    getExistingOrchestrationDb: () => d,
    ensureStructuredAgentSessionHost: async () => undefined,
    inspectTerminalProcessIncarnationLiveness: async (incarnation: string) =>
      verdicts[incarnation] ?? 'unverifiable'
  } as unknown as WorkerTerminalReleaseRuntime
}

describe('sweepStoppedWorkerTerminals', () => {
  it('releases only rows whose process is proven exited', async () => {
    db = new OrchestrationDb(':memory:')
    const exited = leftOwnedStoppedWorker(db, 'exited')
    const live = leftOwnedStoppedWorker(db, 'live')
    const unknown = leftOwnedStoppedWorker(db, 'unknown')

    await sweepStoppedWorkerTerminals(
      fakeRuntime(db, {
        [`pty-exited:${INCARNATION}`]: 'exited',
        [`pty-live:${INCARNATION}`]: 'live'
      }),
      () => false
    )

    expect(db.getWorkerTerminalResourceByOwner(exited)?.release_state).toBe('released')
    expect(db.getWorkerTerminalResourceByOwner(live)?.release_state).toBe('not_requested')
    expect(db.getWorkerTerminalResourceByOwner(unknown)?.release_state).toBe('not_requested')
  })

  it('admits no work once its owner has stopped', async () => {
    db = new OrchestrationDb(':memory:')
    const exited = leftOwnedStoppedWorker(db, 'exited')

    await sweepStoppedWorkerTerminals(
      fakeRuntime(db, { [`pty-exited:${INCARNATION}`]: 'exited' }),
      () => true
    )

    expect(db.getWorkerTerminalResourceByOwner(exited)?.release_state).toBe('not_requested')
  })
})

describe('failed and stopped worker terminal auto-release and alreadySettled stop', () => {
  type WorkerTerminalSpec = {
    handle: string
    paneKey: string
    processIncarnation: string
    tree: LiveProcessTree
    closeMode?: 'kill' | 'unverifiable' | 'transient_unavailable'
    inTurn?: boolean
    transcriptPath?: string
  }

  function createTestRuntime(
    d: OrchestrationDb,
    terminals: Map<string, WorkerTerminalSpec>
  ): OrcaRuntimeService {
    const runtime = new OrcaRuntimeService()
    runtime.setOrchestrationDb(d)
    const hostScope = { kind: 'local' as const, hostId: 'local' }

    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation(
      (handle) => terminals.get(handle)?.paneKey ?? null
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation(
      (handle) => terminals.get(handle)?.processIncarnation ?? null
    )
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) => {
      const spec = terminals.get(handle)
      if (!spec) {
        return null
      }
      return {
        terminalHandle: handle,
        paneKey: spec.paneKey,
        processIncarnation: spec.processIncarnation,
        hostScope
      } as never
    })
    vi.spyOn(runtime, 'showTerminal').mockImplementation(async (handle) => {
      const spec = terminals.get(handle)
      if (!spec) {
        throw new Error('terminal_handle_stale')
      }
      return {
        handle,
        worktreeId: 'repo::worktree',
        status: isPidAlive(spec.tree.childPid) ? 'running' : 'exited'
      } as never
    })
    vi.spyOn(runtime, 'getExactWorkerProviderSession').mockImplementation((handle) => {
      const spec = terminals.get(handle)
      if (!spec?.transcriptPath) {
        return null
      }
      return {
        agent: 'codex',
        processIncarnation: spec.processIncarnation,
        connectionId: null,
        providerSession: {
          id: `sess_${handle}`,
          transcriptPath: spec.transcriptPath
        }
      } as never
    })
    vi.spyOn(runtime, 'readTerminal').mockImplementation(async (handle) => ({
      handle,
      status: 'running',
      tail: [`output for ${handle}`],
      truncated: false,
      nextCursor: '1'
    }))
    vi.spyOn(runtime, 'isWorkerAgentInTurn').mockImplementation((resource) => {
      const spec = terminals.get(resource.terminal_handle)
      return spec?.inTurn === true
    })
    vi.spyOn(runtime, 'inspectTerminalProcessIncarnationLiveness').mockImplementation(
      async (incarnation) => {
        for (const spec of terminals.values()) {
          if (spec.processIncarnation === incarnation) {
            if (spec.closeMode === 'unverifiable') {
              return 'unverifiable'
            }
            return isPidAlive(spec.tree.childPid) || isPidAlive(spec.tree.descendantPid)
              ? 'live'
              : 'exited'
          }
        }
        return 'unverifiable'
      }
    )
    vi.spyOn(runtime, 'closeTerminal').mockImplementation(async (handle) => {
      const spec = terminals.get(handle)
      if (!spec) {
        throw new Error('terminal_handle_stale')
      }
      if (spec.closeMode === 'transient_unavailable') {
        throw new Error('owning host unavailable')
      }
      if (spec.closeMode === 'unverifiable') {
        return {
          handle,
          tabId: `tab_${handle}`,
          ptyKilled: false,
          ptyStopVerdict: 'unverifiable',
          ptyStopReason: 'owning host could not verify child and descendant exit'
        } as never
      }
      const exited = await terminateProcessTreeAndVerify(spec.tree)
      return {
        handle,
        tabId: `tab_${handle}`,
        ptyKilled: exited,
        ...(exited
          ? {}
          : {
              ptyStopVerdict: 'live',
              ptyStopReason: 'process or descendant remained live after kill'
            })
      } as never
    })
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    return runtime
  }

  function seedWorker(
    d: OrchestrationDb,
    name: string,
    opts: {
      state: 'failed' | 'stopped'
      ownership?: 'created' | 'external'
      keepOpen?: boolean
      retainedUserRequested?: boolean
      releaseStateOverride?: 'requested' | 'releasing'
    }
  ): { dispatchId: string; handle: string; paneKey: string; processIncarnation: string } {
    const handle = `term_${name}`
    const paneKey = `tab_${name}:bbbbbbbb-bbbb-4bbb-8bbb-${name.padEnd(12, '0').slice(0, 12)}`
    const processIncarnation = `pty-${name}:${INCARNATION}`
    const task = d.createTask({ runId: 'run_legacy_local', spec: name })
    const started = d.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    d.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle,
      paneKey,
      processIncarnation,
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      terminalOwnership: opts.ownership ?? 'created',
      effects: []
    })
    d.markWorkerDispatchReady(started.dispatch.id)
    if (opts.keepOpen) {
      d.keepWorkerTerminalOpen(paneKey)
    }
    if (opts.state === 'failed') {
      d.failDispatch(started.dispatch.id, 'worker failed', { workerProcessExited: true })
    } else {
      if (opts.keepOpen) {
        d.db
          .prepare("UPDATE worker_dispatches SET state = 'stopped' WHERE dispatch_id = ?")
          .run(started.dispatch.id)
      } else {
        d.beginWorkerStop(started.dispatch.id, 'runtime_test')
        d.settleWorkerStop(started.dispatch.id)
        d.db
          .prepare(
            `UPDATE worker_terminal_resources
                SET ownership_state = ?, release_state = 'not_requested',
                    release_completed_at = NULL, auto_release_at = NULL,
                    auto_release_dispatch_id = NULL
              WHERE owner_dispatch_id = ?`
          )
          .run(opts.ownership === 'external' ? 'external' : 'owned', started.dispatch.id)
      }
    }
    if (opts.retainedUserRequested) {
      d.retainWorkerTerminalResource(started.dispatch.id)
    }
    if (opts.releaseStateOverride) {
      d.db
        .prepare(
          `UPDATE worker_terminal_resources
              SET release_state = ?, release_requested_at = datetime('now'),
                  auto_release_at = NULL
            WHERE owner_dispatch_id = ?`
        )
        .run(opts.releaseStateOverride, started.dispatch.id)
    }
    return { dispatchId: started.dispatch.id, handle, paneKey, processIncarnation }
  }

  it('releases a failed alreadySettled worker via worker-stop, confirms real child+descendant exit, keeps transcript ref, and is idempotent', async () => {
    db = new OrchestrationDb(':memory:')
    const tree = await spawnRealWorkerProcessTree()
    expect(isPidAlive(tree.childPid)).toBe(true)
    expect(isPidAlive(tree.descendantPid)).toBe(true)

    const worker = seedWorker(db, 'failed01', { state: 'failed' })
    const terminals = new Map<string, WorkerTerminalSpec>([
      [
        worker.handle,
        {
          handle: worker.handle,
          paneKey: worker.paneKey,
          processIncarnation: worker.processIncarnation,
          tree,
          transcriptPath: '/tmp/fake-codex-transcript.jsonl'
        }
      ]
    ])
    const runtime = createTestRuntime(db, terminals)
    try {
      const receipt = await stopSingleWorker(runtime, worker.dispatchId, undefined)
      expect(receipt).toMatchObject({
        dispatchId: worker.dispatchId,
        state: 'failed',
        alreadySettled: true,
        processAction: 'closed_agent_terminal'
      })
      expect(isPidAlive(tree.childPid)).toBe(false)
      expect(isPidAlive(tree.descendantPid)).toBe(false)
      expect(db.getWorkerTerminalResourceByOwner(worker.dispatchId)).toMatchObject({
        ownership_state: 'released',
        release_state: 'released',
        archive_source: 'transcript',
        archive_status: 'captured'
      })
      expect(db.getWorkerTerminalArchive(worker.dispatchId)?.kind).toBe('transcript_pin')
      expect(runtime.closeTerminal).toHaveBeenCalledTimes(1)

      // Duplicate stop notification is idempotent and does not close again.
      const duplicate = await stopSingleWorker(runtime, worker.dispatchId, undefined)
      expect(duplicate).toMatchObject({
        dispatchId: worker.dispatchId,
        state: 'failed',
        alreadySettled: true,
        processAction: 'none'
      })
      expect(runtime.closeTerminal).toHaveBeenCalledTimes(1)
    } finally {
      getWorkerTerminalAutoReleaseScheduler(runtime).clear()
    }
  })

  it('auto-releases both failed and stopped workers with real child+descendant processes and excludes temporary pauses', async () => {
    db = new OrchestrationDb(':memory:')
    const failedTree = await spawnRealWorkerProcessTree()
    const stoppedTree = await spawnRealWorkerProcessTree()
    const pausedTree = await spawnRealWorkerProcessTree()

    const failed = seedWorker(db, 'auto_fail', { state: 'failed' })
    const stopped = seedWorker(db, 'auto_stop', { state: 'stopped' })
    const paused = seedWorker(db, 'auto_pause', { state: 'failed' })

    expect(
      deriveWorkerTerminalListState({
        workerState: 'stopped',
        agentTerminalHandle: stopped.handle,
        resource: db.getWorkerTerminalResourceByOwner(stopped.dispatchId) ?? null
      })
    ).toBe('reclaimable')

    const terminals = new Map<string, WorkerTerminalSpec>([
      [
        failed.handle,
        {
          ...failed,
          tree: failedTree,
          transcriptPath: '/tmp/failed-transcript.jsonl'
        }
      ],
      [
        stopped.handle,
        {
          ...stopped,
          tree: stoppedTree,
          transcriptPath: '/tmp/stopped-transcript.jsonl'
        }
      ],
      [
        paused.handle,
        {
          ...paused,
          tree: pausedTree,
          inTurn: true
        }
      ]
    ])
    const runtime = createTestRuntime(db, terminals)
    const scheduler = getWorkerTerminalAutoReleaseScheduler(runtime)
    try {
      scheduler.rearm()
      // Fast-forward armed deadlines to past-due so releaseDue claims them without fake timers interfering with real child wait.
      db.db
        .prepare(
          `UPDATE worker_terminal_resources
              SET auto_release_at = datetime('now', '-5 minutes')
            WHERE auto_release_at IS NOT NULL`
        )
        .run()

      await scheduler.releaseDue()

      expect(isPidAlive(failedTree.childPid)).toBe(false)
      expect(isPidAlive(failedTree.descendantPid)).toBe(false)
      expect(isPidAlive(stoppedTree.childPid)).toBe(false)
      expect(isPidAlive(stoppedTree.descendantPid)).toBe(false)
      expect(db.getWorkerTerminalResourceByOwner(failed.dispatchId)?.release_state).toBe('released')
      expect(db.getWorkerTerminalResourceByOwner(stopped.dispatchId)?.release_state).toBe(
        'released'
      )
      expect(db.getWorkerTerminalArchive(failed.dispatchId)?.kind).toBe('transcript_pin')
      expect(db.getWorkerTerminalArchive(stopped.dispatchId)?.kind).toBe('transcript_pin')

      // Temporarily paused worker (in turn) stays alive and its countdown is suspended, not released.
      expect(isPidAlive(pausedTree.childPid)).toBe(true)
      expect(isPidAlive(pausedTree.descendantPid)).toBe(true)
      expect(db.getWorkerTerminalResourceByOwner(paused.dispatchId)).toMatchObject({
        release_state: 'not_requested',
        auto_release_at: null,
        auto_release_dispatch_id: paused.dispatchId
      })

      // Rearming again must not re-arm a suspended temporary pause.
      scheduler.rearm()
      expect(db.getWorkerTerminalResourceByOwner(paused.dispatchId)?.auto_release_at).toBeNull()
      expect(WORKER_TERMINAL_AUTO_RELEASE_GRACE_MS).toBeGreaterThan(0)
    } finally {
      scheduler.clear()
    }
  })

  it('recovers interrupted release cleanup after restart and stays idempotent on duplicate reconciliation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-worker-release-restart-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'orchestration.db')

    const tree = await spawnRealWorkerProcessTree()
    const firstDb = new OrchestrationDb(dbPath)
    const worker = seedWorker(firstDb, 'restart01', {
      state: 'failed',
      releaseStateOverride: 'releasing'
    })
    firstDb.close()

    // Reopen database on a fresh runtime (simulating Orca restart).
    db = new OrchestrationDb(dbPath)
    const terminals = new Map<string, WorkerTerminalSpec>([
      [
        worker.handle,
        {
          ...worker,
          tree,
          transcriptPath: '/tmp/restart-transcript.jsonl'
        }
      ]
    ])
    const runtime = createTestRuntime(db, terminals)
    try {
      const firstPass = await reconcileRequestedWorkerTerminalReleases(runtime)
      expect(firstPass).toMatchObject({ attempted: 1, released: 1, pending: 0, unknown: 0 })
      expect(isPidAlive(tree.childPid)).toBe(false)
      expect(isPidAlive(tree.descendantPid)).toBe(false)
      expect(db.getWorkerTerminalResourceByOwner(worker.dispatchId)?.release_state).toBe('released')
      expect(runtime.closeTerminal).toHaveBeenCalledTimes(1)

      // Duplicate reconciliation pass is a no-op.
      const secondPass = await reconcileRequestedWorkerTerminalReleases(runtime)
      expect(secondPass).toMatchObject({ attempted: 0, released: 0 })
      expect(runtime.closeTerminal).toHaveBeenCalledTimes(1)
    } finally {
      getWorkerTerminalAutoReleaseScheduler(runtime).clear()
    }
  })

  it('preserves foreign, keep-open, and retained terminals across auto-release and alreadySettled stop', async () => {
    db = new OrchestrationDb(':memory:')
    const externalTree = await spawnRealWorkerProcessTree()
    const keptTree = await spawnRealWorkerProcessTree()
    const retainedTree = await spawnRealWorkerProcessTree()

    const external = seedWorker(db, 'ext01', { state: 'failed', ownership: 'external' })
    const kept = seedWorker(db, 'kept01', { state: 'failed', keepOpen: true })
    const retained = seedWorker(db, 'ret01', { state: 'failed', retainedUserRequested: true })

    const terminals = new Map<string, WorkerTerminalSpec>([
      [external.handle, { ...external, tree: externalTree }],
      [kept.handle, { ...kept, tree: keptTree }],
      [retained.handle, { ...retained, tree: retainedTree }]
    ])
    const runtime = createTestRuntime(db, terminals)
    const scheduler = getWorkerTerminalAutoReleaseScheduler(runtime)
    try {
      scheduler.rearm()
      await scheduler.releaseDue()

      for (const w of [external, kept, retained]) {
        const receipt = await stopSingleWorker(runtime, w.dispatchId, undefined)
        expect(receipt).toMatchObject({
          dispatchId: w.dispatchId,
          alreadySettled: true,
          processAction: 'none'
        })
      }

      expect(runtime.closeTerminal).not.toHaveBeenCalled()
      expect(isPidAlive(externalTree.childPid)).toBe(true)
      expect(isPidAlive(keptTree.childPid)).toBe(true)
      expect(isPidAlive(retainedTree.childPid)).toBe(true)
      expect(db.getWorkerTerminalResourceByOwner(external.dispatchId)?.ownership_state).toBe(
        'external'
      )
      expect(db.getWorkerTerminalResourceByOwner(kept.dispatchId)).toMatchObject({
        release_state: 'retained',
        retained_reason: 'user_kept'
      })
      expect(db.getWorkerTerminalResourceByOwner(retained.dispatchId)).toMatchObject({
        release_state: 'retained',
        retained_reason: 'user_requested'
      })
    } finally {
      scheduler.clear()
    }
  })

  it('records release_unknown on unverifiable exit and bounds retries with preserved reason when host is unavailable', async () => {
    db = new OrchestrationDb(':memory:')
    const unverifiableTree = await spawnRealWorkerProcessTree()
    const unavailableTree = await spawnRealWorkerProcessTree()

    const unverifiable = seedWorker(db, 'unverif01', { state: 'failed' })
    const unavailable = seedWorker(db, 'unavail01', {
      state: 'stopped',
      releaseStateOverride: 'requested'
    })

    const terminals = new Map<string, WorkerTerminalSpec>([
      [
        unverifiable.handle,
        {
          ...unverifiable,
          tree: unverifiableTree,
          closeMode: 'unverifiable'
        }
      ],
      [
        unavailable.handle,
        {
          ...unavailable,
          tree: unavailableTree,
          closeMode: 'transient_unavailable'
        }
      ]
    ])
    const runtime = createTestRuntime(db, terminals)
    try {
      // Unverifiable exit via alreadySettled stop records release_unknown and does NOT mark released.
      const receipt = await stopSingleWorker(runtime, unverifiable.dispatchId, undefined)
      expect(receipt.alreadySettled).toBe(true)
      expect(db.getWorkerTerminalResourceByOwner(unverifiable.dispatchId)).toMatchObject({
        release_state: 'unknown'
      })
      expect(db.getWorkerTerminalResourceByOwner(unverifiable.dispatchId)?.release_error).toContain(
        'owning host could not verify child and descendant exit'
      )
      expect(
        deriveWorkerTerminalListState({
          workerState: 'failed',
          agentTerminalHandle: unverifiable.handle,
          resource: db.getWorkerTerminalResourceByOwner(unverifiable.dispatchId) ?? null
        })
      ).toBe('release_unknown')

      // Unavailable host preserves release_pending + reason, then stops retrying after bounded attempts.
      const firstRetry = await reconcileRequestedWorkerTerminalReleases(runtime)
      expect(firstRetry).toMatchObject({ attempted: 1, pending: 1, unknown: 0 })
      expect(db.getWorkerTerminalResourceByOwner(unavailable.dispatchId)).toMatchObject({
        release_state: 'releasing',
        release_error: 'owning host unavailable'
      })
      expect(
        deriveWorkerTerminalListState({
          workerState: 'stopped',
          agentTerminalHandle: unavailable.handle,
          resource: db.getWorkerTerminalResourceByOwner(unavailable.dispatchId) ?? null
        })
      ).toBe('release_pending')

      for (let i = 0; i < 6; i += 1) {
        await reconcileRequestedWorkerTerminalReleases(runtime)
      }
      const afterBound = db.getWorkerTerminalResourceByOwner(unavailable.dispatchId)
      expect(afterBound).toMatchObject({
        release_state: 'unknown',
        release_error: 'owning host unavailable'
      })
      const closeCallsForUnavailable = vi
        .mocked(runtime.closeTerminal)
        .mock.calls.filter(([h]) => h === unavailable.handle).length
      expect(closeCallsForUnavailable).toBeLessThanOrEqual(5)

      // Subsequent reconciliation does not retry an exhausted release_unknown row.
      await reconcileRequestedWorkerTerminalReleases(runtime)
      const closeCallsAfter = vi
        .mocked(runtime.closeTerminal)
        .mock.calls.filter(([h]) => h === unavailable.handle).length
      expect(closeCallsAfter).toBe(closeCallsForUnavailable)
    } finally {
      getWorkerTerminalAutoReleaseScheduler(runtime).clear()
    }
  })
})
