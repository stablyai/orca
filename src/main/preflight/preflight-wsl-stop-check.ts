import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import {
  noteWslDistroMayHaveStopped,
  wasWslDistroMayHaveStoppedSince
} from '../wsl/discovery/wsl-background-distro-gate'
import { isWslUserActFor } from '../wsl/discovery/wsl-user-act-scope'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'

/** `canStart` for a preflight run: throws the refusal, so it never reads as "not installed". */
export async function mayStartPreflightWsl(target: WslPreflightTarget): Promise<boolean> {
  await assertWslDistroRunningForExec(target.distro, { fresh: true })
  return true
}

/** For a `catch` that would report "not installed": passes on that the distro was refused. */
export function rethrowWslRefusal(error: unknown): void {
  if (error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError) {
    throw error
  }
}

export type WslRunFailure = {
  message?: string
  code?: unknown
  stderr?: string
  timedOut?: boolean
}

/** Throws when a stop, not the guest's tools, may have ended a run begun at `startedAt`. */
export async function assertWslFailureWasNotStop(
  target: WslPreflightTarget,
  startedAt: number,
  failure: WslRunFailure
): Promise<void> {
  // 127 is the guest shell's own "not found".
  if (failure.code === 127) {
    return
  }
  const { distro } = target
  const stopSignDuringRun = distro ? wasWslDistroMayHaveStoppedSince(distro, startedAt) : false
  // A killed wsl.exe says nothing, and WSL still lists a stopping distro for a while.
  if (distro && typeof failure.code === 'number' && !failure.timedOut && !failure.stderr?.trim()) {
    noteWslDistroMayHaveStopped(distro)
  }
  await assertWslDistroRunningForExec(distro, { fresh: true })
  if (distro && stopSignDuringRun && !isWslUserActFor(distro)) {
    throw new WslDistroUnverifiableError(distro)
  }
}
