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
import {
  activeWslDefaultUserActDistro,
  isWslUserActFor,
  UNRESOLVED_WSL_DEFAULT_ACT_DISTRO
} from '../wsl/discovery/wsl-user-act-scope'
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

/** Silent failures in a distro that proved to run on: no sign of a stop until the command works. */
const silentFailures = new Set<string>()
/** One check runs several commands; after a false alarm its re-ask must end with an answer. */
const FALSE_ALARM_PAUSE_MS = 60_000
const falseAlarmAt = new Map<string, number>()

function effectivePreflightWslDistro(target: WslPreflightTarget): string | undefined {
  const activeDefault = activeWslDefaultUserActDistro()
  return (
    target.distro?.trim() ||
    (activeDefault && activeDefault !== UNRESOLVED_WSL_DEFAULT_ACT_DISTRO
      ? activeDefault
      : undefined)
  )
}

function silentFailureKey(distro: string, command: string): string {
  return `${distro.toLowerCase()}\0${command}`
}

export function notePreflightWslWorked(target: WslPreflightTarget, command: string): void {
  silentFailures.delete(silentFailureKey(effectivePreflightWslDistro(target) ?? '', command))
}

/** Right after a stop sign `canStart` waits for a list that proves the distro runs. */
export function preflightWslBudgetMs(target: WslPreflightTarget, budgetMs: number): number {
  const distro = effectivePreflightWslDistro(target)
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
  const distro = effectivePreflightWslDistro(target)
  const stopSignDuringRun = distro ? wasWslDistroMayHaveStoppedSince(distro, run.startedAt) : false
  const exited = typeof code === 'number' && !failure.timedOut
  const spoke = Boolean(failure.stdout?.trim() || failure.stderr?.trim())
  // A killed wsl.exe says nothing, and WSL still lists a stopping distro for a while.
  const silent = exited && !spoke
  const distroKey = distro?.toLowerCase() ?? ''
  const key = silentFailureKey(distro ?? '', run.command)
  const notes =
    silent &&
    !silentFailures.has(key) &&
    performance.now() - (falseAlarmAt.get(distroKey) ?? -Infinity) > FALSE_ALARM_PAUSE_MS
  if (distro && notes) {
    noteWslDistroMayHaveStopped(distro)
  }
  await assertWslDistroRunningForExec(target.distro, { fresh: true })
  // A user act passes without a list, so it proves nothing.
  if (!distro || isWslUserActFor(distro)) {
    return
  }
  if (silent) {
    silentFailures.add(key)
  }
  // Not for a known silent tool: each check would renew the pause.
  if (notes) {
    falseAlarmAt.set(distroKey, performance.now())
  }
  if (stopSignDuringRun && !(exited && spoke)) {
    throw new WslDistroUnverifiableError(distro)
  }
}
