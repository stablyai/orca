import {
  assertWslUncPathRunning,
  blockedWslDistroForPath,
  runAsWslUserAct,
  wslBlockedDistroError,
  WSL_UNC_RUNNING_LEASE_MS,
  WslDistroUnverifiableError,
  type BlockedWslDistro
} from '../filesystem/wsl-unc-access-gate'
import { wasWslDistroWokenSince } from './wsl-background-distro-gate'
import { peekConfirmedRunningWslDistrosObservation } from './wsl-running-distro-cache'
import { isWslUserActFor, runAsWslUserAct as runScopedWslUserAct } from './wsl-user-act-scope'
import {
  resolveWslDefaultDistro,
  runWithWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT,
  type WslDefaultDistro
} from './wsl-default-distro'
import { noteWslDefaultDistroWoken } from './wsl-default-distro-woken'

// A user act for a default distro Orca couldn't name; its gated runs pass, nothing else's do.
const UNRESOLVED_DEFAULT_DISTRO = '\u0000unresolved-default'
const DEFAULT_DISTRO_LABEL = 'the default distro'

/** The distro a run in `distro` (null: the default) lands in. */
async function resolveWslExecDistro(distro: string | null | undefined): Promise<WslDefaultDistro> {
  if (process.platform !== 'win32') {
    return null
  }
  return distro?.trim() || resolveWslDefaultDistro()
}

/**
 * Why a background `wsl.exe` run in `distro` (null: the default) must not start now, or null when
 * it may. Any `-d`/`--exec` boots a stopped distro; a user act for that distro passes.
 */
export async function blockedWslDistroForExec(
  distro: string | null | undefined,
  /** `fresh`: only a running list read from now on counts, for a later step of the same work. */
  options: { fresh?: boolean } = {}
): Promise<BlockedWslDistro | null> {
  const target = await resolveWslExecDistro(distro)
  if (target === UNRESOLVED_WSL_DEFAULT) {
    // Fails closed: a no-`-d` run boots whatever the default is.
    return isWslUserActFor(UNRESOLVED_DEFAULT_DISTRO)
      ? null
      : { distro: DEFAULT_DISTRO_LABEL, state: 'unverifiable' }
  }
  return target
    ? blockedWslDistroForPath('', target, options.fresh ? { leaseMs: 0, fresh: true } : {})
    : null
}

/** Throws WslDistroStoppedError/WslDistroUnverifiableError when `blockedWslDistroForExec` refuses. */
export async function assertWslDistroRunningForExec(
  distro: string | null | undefined,
  options: { fresh?: boolean } = {}
): Promise<void> {
  const target = await resolveWslExecDistro(distro)
  if (target === UNRESOLVED_WSL_DEFAULT) {
    if (!isWslUserActFor(UNRESOLVED_DEFAULT_DISTRO)) {
      throw new WslDistroUnverifiableError(DEFAULT_DISTRO_LABEL)
    }
    return
  }
  if (target) {
    await assertWslUncPathRunning('', target, options)
  }
}

/** The last list that worked omits `distro` and Orca has not started it since. */
function wasLastListedStopped(distro: string): boolean {
  const last = peekConfirmedRunningWslDistrosObservation()
  return (
    last !== null &&
    distro !== DEFAULT_DISTRO_LABEL &&
    !last.distros.some((name) => name.toLowerCase() === distro.toLowerCase()) &&
    // A list can still omit a distro that is booting.
    !wasWslDistroWokenSince(distro, last.probeStartedAt - WSL_UNC_RUNNING_LEASE_MS)
  )
}

/**
 * For someone looking at the answer: "stopped" from an earlier list is asked again, since only WSL
 * knows of a start outside Orca. A list never starts a distro; one that fails keeps "stopped".
 */
export async function assertWslDistroRunningNow(distro: string | null | undefined): Promise<void> {
  const askedAt = performance.now()
  let blocked = await blockedWslDistroForExec(distro)
  const listedAt = peekConfirmedRunningWslDistrosObservation()?.probeStartedAt ?? -Infinity
  if (blocked?.state === 'stopped' && listedAt < askedAt) {
    blocked = await blockedWslDistroForExec(distro, { fresh: true })
  }
  if (blocked) {
    const stopped = blocked.state === 'unverifiable' && wasLastListedStopped(blocked.distro)
    throw wslBlockedDistroError(stopped ? { ...blocked, state: 'stopped' } : blocked)
  }
}

/** `canStart` for background work with several runs: throws the refusal once the distro stopped. */
export async function mayStartWslExec(distro: string | null | undefined): Promise<boolean> {
  await assertWslDistroRunningForExec(distro, { fresh: true })
  return true
}

/**
 * A terminal launch someone asked for runs as a user act on its distro (null: the default); a
 * passive restore (#35813) or a non-WSL launch runs as-is, so the background gates apply to it.
 */
export function runAsWslLaunchUserAct<T>(
  launch: { isWsl: boolean; passiveRestore: boolean; distro: string | null | undefined },
  act: () => Promise<T>
): Promise<T> {
  return launch.isWsl && !launch.passiveRestore
    ? runAsWslExecUserAct(launch.distro ?? null, act)
    : act()
}

/** Runs `act` as a user act on `distro` (null: the default), so its `wsl.exe` runs may start it. */
export async function runAsWslExecUserAct<T>(
  distro: string | null | undefined,
  act: () => Promise<T>
): Promise<T> {
  const target = await resolveWslExecDistro(distro)
  const run = (): Promise<T> =>
    target === UNRESOLVED_WSL_DEFAULT
      ? // A held "stopped" for the default's own name must end once the act may have started it.
        runScopedWslUserAct(UNRESOLVED_DEFAULT_DISTRO, act).finally(
          () => void noteWslDefaultDistroWoken().catch(() => {})
        )
      : runAsWslUserAct(target, act)
  // An unnamed act pins its default, so gates and the hook relay inside it name the same distro.
  return distro?.trim() ? run() : runWithWslDefaultDistro(target, run)
}
