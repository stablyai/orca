import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import {
  noteWslDistroMayHaveStopped,
  wasWslDistroMayHaveStoppedSince
} from '../wsl/discovery/wsl-background-distro-gate'
import { WSL_STOP_CONFIRM_MS } from '../wsl/discovery/wsl-distro-stop-window'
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
  stdout?: string
  stderr?: string
  timedOut?: boolean
}

/** A tool that always fails silently is no stop: noted once per distro and command, until it works. */
const silentFailures = new Set<string>()
/** One check runs several commands; its re-ask must end with an answer, not with the next one's note. */
const STOP_NOTE_PAUSE_MS = 60_000

function silentFailureKey(distro: string, command: string): string {
  return `${distro.toLowerCase()}\0${command}`
}

export function notePreflightWslWorked({ distro }: WslPreflightTarget, command: string): void {
  silentFailures.delete(silentFailureKey(distro ?? '', command))
}

/** Right after a stop sign `canStart` waits for a list that proves the distro runs. */
export function preflightWslBudgetMs({ distro }: WslPreflightTarget, budgetMs: number): number {
  return distro && wasWslDistroMayHaveStoppedSince(distro, performance.now() - WSL_STOP_CONFIRM_MS)
    ? budgetMs + WSL_STOP_CONFIRM_MS
    : budgetMs
}

/** Throws when a stop, not the guest's tools, may have ended a run begun at `startedAt`. */
export async function assertWslFailureWasNotStop(
  target: WslPreflightTarget,
  run: { command: string; startedAt: number },
  failure: WslRunFailure
): Promise<void> {
  const { code } = failure
  // 127 is the guest shell's own "not found".
  if (code === 127) {
    return
  }
  const { distro } = target
  const stopSignDuringRun = distro ? wasWslDistroMayHaveStoppedSince(distro, run.startedAt) : false
  const exited = typeof code === 'number' && !failure.timedOut
  const spoke = Boolean(failure.stdout?.trim() || failure.stderr?.trim())
  // A killed wsl.exe says nothing, and WSL still lists a stopping distro for a while.
  if (distro && exited && !spoke) {
    const key = silentFailureKey(distro, run.command)
    if (
      !silentFailures.has(key) &&
      !wasWslDistroMayHaveStoppedSince(distro, performance.now() - STOP_NOTE_PAUSE_MS)
    ) {
      noteWslDistroMayHaveStopped(distro)
    }
    silentFailures.add(key)
  }
  await assertWslDistroRunningForExec(distro, { fresh: true })
  if (distro && stopSignDuringRun && !(exited && spoke) && !isWslUserActFor(distro)) {
    throw new WslDistroUnverifiableError(distro)
  }
}
