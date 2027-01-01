import type * as pty from 'node-pty'
import { PhysicalExitTracker } from '#shared/process-observation/physical-exit-tracker'
import { killWithDescendantSweep } from '../../pty/process-retirement/pty-descendant-termination'
import { excludeCodexManagedDaemons } from '../../pty/process-retirement/pty-shell-job-preservation'
import { terminateShutdownDescendants } from '../../daemon/sessions/terminal-descendant-shutdown'
import { forceKillPosixPtyProcessGroupsSync } from '../../pty/process-retirement/posix-pty-process-groups'
import { shouldHangUpPosixPtyRoot } from '../../pty/process-retirement/posix-pty-root-hangup'
import {
  forceKillPosixGroup,
  groupSweepFor,
  hangUpThenForceKillPosixGroup
} from './local-pty-posix-group-kill'
import { terminatePtyJob } from '../../windows/windows-pty-job'
import {
  clearLocalPtyForceKillTimer,
  clearPtyState,
  disposePtyExitListener,
  disposePtyListeners,
  ensurePtyEnding,
  ptyAgentSessionIds,
  ptyEndings,
  ptyLastRecognizedForeground,
  ptyPhysicalExits,
  ptyProcesses,
  ptyReportsChildExitStatus,
  ptyShutdownOperations,
  restoreTerminationMode,
  ptyLoadGeneration,
  runPtyCleanup,
  type PtyShutdownOperation
} from './local-pty-provider-state'
import {
  cancelAllPendingLocalPtySpawns,
  cancelPendingLocalPtySpawns
} from './local-pty-spawn-state'

export const LOCAL_PTY_PHYSICAL_EXIT_TIMEOUT_MS = 8_000
export const LOCAL_PTY_GRACEFUL_FORCE_TIMEOUT_MS = 5_000
export const LOCAL_PTY_FORCE_KILL_RETRY_MS = 250

export function createPtyPhysicalExit(id: string): void {
  ptyPhysicalExits.set(id, new PhysicalExitTracker())
}

function waitForPtyPhysicalExit(id: string, physicalExit?: PhysicalExitTracker): Promise<void> {
  if (!physicalExit) {
    return Promise.reject(new Error(`PTY "${id}" exit tracking unavailable`))
  }
  return physicalExit.waitForExit(
    LOCAL_PTY_PHYSICAL_EXIT_TIMEOUT_MS,
    () => new Error(`Timed out waiting for PTY process exit: ${id}`)
  )
}

const isRustPtyHost = (proc: pty.IPty): boolean =>
  'isRustPtyHost' in proc && proc.isRustPtyHost === true

function killLocalPtyProcess(
  id: string,
  proc: pty.IPty,
  immediate: boolean,
  hangUpRoot = false
): Promise<void> | void {
  if (process.platform === 'win32') {
    proc.kill()
  } else if (!immediate) {
    proc.kill('SIGTERM')
  } else if (hangUpRoot) {
    return hangUpThenForceKillPosixGroup(id, proc)
  } else {
    return forceKillPosixGroup(id, proc)
  }
}

function releasePtyHandleAfterKill(proc: pty.IPty): void {
  // Shutdown/orphan cleanup can overlap; retain onExit and tracking until physical exit.
  // RustPtyHandle.destroy() clears exit listeners immediately, so wait for physical onExit instead.
  if (!isRustPtyHost(proc)) {
    destroyPtyProcess(proc, { alreadyKilled: true })
  }
}

function armLocalPtyForceKill(
  id: string,
  proc: pty.IPty,
  options: { delayMs?: number; attemptsRemaining?: number } = {}
): void {
  // Held by reference: a sweep that fails after the exit must not mark the id's next PTY.
  const ending = ptyEndings.get(id)
  if (ptyProcesses.get(id) !== proc || ending?.terminationMode !== 'graceful') {
    return
  }
  const attemptsRemaining = options.attemptsRemaining ?? 2
  const timer = setTimeout(() => {
    ending.forceKillTimer = undefined
    if (ptyProcesses.get(id) !== proc || ending.terminationMode !== 'graceful') {
      return
    }
    ending.terminationMode = 'force'
    // Graceful mode is POSIX-only, so this deadline never reaches the ConPTY kill path.
    forceKillPosixGroup(id, proc).catch((error: unknown) => {
      ending.terminationMode = 'graceful'
      console.error('[pty] failed to force-kill PTY after graceful deadline', { id, error })
      // Why: a transient native rejection must not consume the only SIGKILL owner while shutdown still awaits physical exit.
      if (attemptsRemaining > 1) {
        armLocalPtyForceKill(id, proc, {
          delayMs: LOCAL_PTY_FORCE_KILL_RETRY_MS,
          attemptsRemaining: attemptsRemaining - 1
        })
      }
    })
  }, options.delayMs ?? LOCAL_PTY_GRACEFUL_FORCE_TIMEOUT_MS)
  timer.unref?.()
  ending.forceKillTimer = timer
}

export function destroyPtyProcess(proc: pty.IPty, options: { alreadyKilled?: boolean } = {}): void {
  // Why: neutralize proc.kill before destroy(), whose close-listener SIGHUPs a possibly-recycled POSIX pid; destroy() frees the ptmx fd; on Windows destroy() is itself kill().
  if (process.platform === 'win32' && options.alreadyKilled && !isRustPtyHost(proc)) {
    return
  }
  if (process.platform !== 'win32') {
    ;(proc as unknown as { kill: (sig?: string) => void }).kill = () => {}
  }
  try {
    ;(proc as unknown as { destroy?: () => void }).destroy?.()
  } catch {
    /* swallow — already torn down */
  }
}

function requestPtyTermination(id: string, proc: pty.IPty): void {
  runPtyCleanup(id)
  disposePtyListeners(id)
  // A pending deadline sweep owns escalation until it settles; a rejected one hands it back here.
  groupSweepFor(proc).afterSettled(() => finishPtyTermination(id, proc))
}

function finishPtyTermination(id: string, proc: pty.IPty): void {
  if (ptyProcesses.get(id) !== proc) {
    // Exited while the sweep ran: its pid may be reused, so only release the handle.
    destroyPtyProcess(proc, { alreadyKilled: true })
    return
  }
  const ending = ensurePtyEnding(id)
  const previousMode = ending.terminationMode
  const revertOnError = (): void => {
    if (restoreTerminationMode(id, proc, 'force', previousMode) && previousMode === 'graceful') {
      armLocalPtyForceKill(id, proc, {
        delayMs: LOCAL_PTY_FORCE_KILL_RETRY_MS,
        attemptsRemaining: 1
      })
    }
  }
  // Escalate outstanding graceful shutdown before cleanup neutralizes kill and disables its deadline.
  if (previousMode !== 'force') {
    clearLocalPtyForceKillTimer(id)
    ending.terminationMode = 'force'
    try {
      const pendingKill = killLocalPtyProcess(id, proc, true)
      if (pendingKill) {
        void pendingKill.then(() => releasePtyHandleAfterKill(proc), revertOnError)
        return
      }
    } catch {
      revertOnError()
      return
    }
  }
  releasePtyHandleAfterKill(proc)
}

function requestTrackedPtyShutdown(
  id: string,
  proc: pty.IPty,
  immediate: boolean,
  hangUpRoot = false
): Promise<void> | void {
  const ending = ensurePtyEnding(id)
  const previousMode = ending.terminationMode
  // Bare ConPTY kill closes the pseudoconsole; Windows has no graceful-signal phase.
  const requestedMode = immediate || process.platform === 'win32' ? 'force' : 'graceful'
  if (previousMode && (requestedMode !== 'force' || previousMode === 'force')) {
    return
  }
  // Asked for now, whatever an earlier sweep that failed to land wanted.
  ending.isOrphanSweep = false
  ending.terminationMode = requestedMode
  const revert = (error: unknown): never => {
    if (
      restoreTerminationMode(id, proc, requestedMode, previousMode) &&
      previousMode === 'graceful' &&
      !ending.forceKillTimer
    ) {
      armLocalPtyForceKill(id, proc)
    }
    throw error
  }
  try {
    const pendingKill = killLocalPtyProcess(id, proc, immediate, hangUpRoot)
    if (requestedMode === 'graceful') {
      armLocalPtyForceKill(id, proc)
    } else {
      clearLocalPtyForceKillTimer(id)
    }
    return pendingKill?.catch(revert)
  } catch (error) {
    revert(error)
  }
}

async function shutdownTrackedPty(
  id: string,
  proc: pty.IPty,
  operation: PtyShutdownOperation
): Promise<void> {
  const physicalExit = ptyPhysicalExits.get(id)
  const isAgent = ptyAgentSessionIds.has(id)
  const shellIsRootChild = ptyReportsChildExitStatus.get(id) === false
  let hangUpRoot = false
  let rootKill: Promise<void> | undefined
  const signalRoot = (): void => {
    // Natural exit can race descendant capture; never signal after losing this PTY handle.
    if (ptyProcesses.get(id) !== proc) {
      return
    }
    // Cancel startup delivery now, but keep the exit listener and ownership maps until node-pty reports physical exit.
    runPtyCleanup(id)
    operation.rootSignalled = true
    rootKill = requestTrackedPtyShutdown(id, proc, operation.immediate, hangUpRoot) ?? undefined
  }
  if (isAgent || operation.immediate) {
    // Typed agents also detach tool process groups; immediate close must snapshot before root exit.
    await killWithDescendantSweep(proc.pid, signalRoot, {
      ownsRoot: () => ptyProcesses.get(id) === proc,
      terminateOwnedTree: () =>
        terminatePtyJob(proc, isAgent || ptyLastRecognizedForeground.get(id)?.pid != null),
      terminateDescendants: (snapshot) =>
        excludeCodexManagedDaemons(snapshot)
          .then((owned) => terminateShutdownDescendants(owned, shellIsRootChild))
          .then((verdict) => {
            hangUpRoot = !isAgent && shouldHangUpPosixPtyRoot(verdict, shellIsRootChild)
          }),
      // Group SIGKILL must wait out the SIGTERM grace so agents can run exit hooks (Claude SessionEnd).
      awaitEscalation: () => operation.immediate
    })
  } else {
    signalRoot()
  }
  await rootKill
  await waitForPtyPhysicalExit(id, physicalExit)
}

export async function shutdownLocalPty(
  id: string,
  opts: { immediate?: boolean; keepHistory?: boolean }
): Promise<void> {
  cancelPendingLocalPtySpawns(id)
  const pending = ptyShutdownOperations.get(id)
  if (pending) {
    if (opts.immediate === true) {
      pending.immediate = true
      if (pending.rootSignalled && ptyProcesses.get(id) === pending.proc) {
        await requestTrackedPtyShutdown(id, pending.proc, true)
      }
    }
    await pending.promise
    return
  }
  const proc = ptyProcesses.get(id)
  if (!proc) {
    return
  }
  const entry: PtyShutdownOperation = {
    promise: Promise.resolve(),
    immediate: opts.immediate === true,
    rootSignalled: false,
    proc
  }
  entry.promise = shutdownTrackedPty(id, proc, entry)
  ptyShutdownOperations.set(id, entry)
  try {
    await entry.promise
  } finally {
    if (ptyShutdownOperations.get(id) === entry) {
      ptyShutdownOperations.delete(id)
    }
  }
}

export function killOrphanedLocalPtys(
  currentGeneration: number,
  canSweep: (id: string) => boolean
): { id: string }[] {
  const killed: { id: string }[] = []
  for (const [id, proc] of ptyProcesses) {
    if ((ptyLoadGeneration.get(id) ?? -1) < currentGeneration && canSweep(id)) {
      if (!ptyEndings.get(id)?.terminationMode && !ptyShutdownOperations.has(id)) {
        ensurePtyEnding(id).isOrphanSweep = true
      }
      requestPtyTermination(id, proc)
      killed.push({ id })
    }
  }
  return killed
}

export function killAllLocalPtys(): void {
  cancelAllPendingLocalPtySpawns()
  for (const [id, proc] of ptyProcesses) {
    runPtyCleanup(id)
    disposePtyListeners(id)
    disposePtyExitListener(id)
    if (!(process.platform === 'win32' && ptyEndings.get(id)?.terminationMode)) {
      try {
        if (ptyAgentSessionIds.has(id) && process.platform !== 'win32') {
          // Synchronous quit must sweep agent groups before releasing node-pty or OMP workers can survive.
          forceKillPosixPtyProcessGroupsSync(proc.pid, () => proc.kill('SIGKILL'))
        } else {
          proc.kill()
        }
      } catch {
        /* Process may already be dead. */
      }
    }
    // App exit is the final ownership boundary; NAPI callbacks cannot survive FreeEnvironment.
    destroyPtyProcess(proc, { alreadyKilled: true })
    // Resolve overlapping shutdown waiters at the app-exit boundary replacing node-pty onExit.
    ptyPhysicalExits.get(id)?.markExited()
    clearPtyState(id)
  }
}
