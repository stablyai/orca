/**
 * Every local Git call follows its project's runtime, not only the callers that remember to pass
 * it: a `C:\` project whose runtime is WSL runs WSL Git unless it chose Git for Windows. Mixing the
 * two on one checkout is what lets one Git prune the other's worktrees. A UNC cwd already
 * names its distro; a caller that must run the host's Git anyway says so with `hostGit: true`.
 */
import { isWslDistroNotFoundFailure } from '../../../wsl/discovery/wsl-distro-unsupported'
import {
  throwIfWslStopTripped,
  withWslStopTripwire
} from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'

type RoutableGitOptions = {
  cwd: string
  wslDistro?: string
  /** Runs the host's Git even in a WSL-runtime project; the call site says why. */
  hostGit?: true
}

/** The distro a local folder's project runs Git in, or undefined for the host's Git. */
export type LocalGitRuntimeRouter = ((cwd: string) => string | undefined) & {
  /** True for a known folder of a pre-rollout repo, whose host Git is by design. */
  isLegacyGitFolder?: (cwd: string) => boolean
}

let router: LocalGitRuntimeRouter | null = null
type BackgroundWslGitGate = {
  isRunning: (distro: string) => Promise<boolean>
  /** Whether the distro may have stopped at or after `since` (performance.now()). */
  mayHaveStoppedSince: (distro: string, since: number) => boolean
}

let backgroundGate: BackgroundWslGitGate | null = null

/** Main installs the store-backed router once the profile loads; null in tests and other hosts. */
export function setLocalGitRuntimeRouter(next: LocalGitRuntimeRouter | null): void {
  router = next
}

/** Background Git on a WSL `C:\` project waits for its distro instead of booting it. */
export function setBackgroundWslGitGate(next: BackgroundWslGitGate | null): void {
  backgroundGate = next
}

/** True with the project-runtime Git router on, so callers can pick routing-aware paths only then. */
export function isLocalGitRuntimeRouterInstalled(): boolean {
  return router !== null
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/

export function routeLocalGitOptions<T extends RoutableGitOptions>(options: T): T {
  if (
    !router ||
    process.platform !== 'win32' ||
    options.wslDistro ||
    options.hostGit ||
    !WINDOWS_DRIVE_PATH.test(options.cwd)
  ) {
    return options
  }
  const wslDistro = router(options.cwd)
  return wslDistro ? { ...options, wslDistro } : options
}

/** The distro a local folder's Git runs in under the router, or undefined for the host's Git. */
export function localGitRuntimeDistro(cwd: string): string | undefined {
  return routeLocalGitOptions<RoutableGitOptions>({ cwd }).wslDistro
}

export class WslGitSkippedError extends Error {
  constructor(
    readonly distro: string,
    readonly reason: 'distro-missing' | 'distro-stopped'
  ) {
    super(
      reason === 'distro-missing'
        ? `WSL distro ${distro} is not installed, so its Git can't run.`
        : `WSL distro ${distro} is stopped; background Git waits until it runs.`
    )
    this.name = 'WslGitSkippedError'
  }
}

// Long enough that a poller's next ticks fail fast, short enough to notice a reinstall.
const MISSING_DISTRO_TTL_MS = 30_000
const missingUntil = new Map<string, number>()

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/**
 * The checks before a WSL Git call starts, or null when there are none: a distro WSL just said is
 * missing fails at once rather than spawning wsl.exe again, and background Git on a Windows-drive
 * project never boots a stopped distro. Resolves to a check to run right before the spawn: the
 * distro may stop while the call waits in the admission queue.
 */
export function admitWslGit(
  options: RoutableGitOptions & { admissionTier?: GitAdmissionTier },
  now: number = Date.now()
): Promise<() => void> | null {
  const distro = options.wslDistro
  // Only with the router installed; otherwise every call runs exactly as before it.
  if (!distro || !router) {
    return null
  }
  const until = missingUntil.get(distroKey(distro))
  if (until !== undefined && until > now) {
    return Promise.reject(new WslGitSkippedError(distro, 'distro-missing'))
  }
  // A pre-rollout repo's own worktree commands run as they did before WSL hosts: no waiting.
  const gate = backgroundGate
  if (
    options.admissionTier !== 'background' ||
    !gate ||
    !WINDOWS_DRIVE_PATH.test(options.cwd) ||
    router.isLegacyGitFolder?.(options.cwd) === true
  ) {
    return null
  }
  return gate.isRunning(distro).then((running) => {
    if (!running) {
      throw new WslGitSkippedError(distro, 'distro-stopped')
    }
    const since = performance.now()
    return () => {
      if (gate.mayHaveStoppedSince(distro, since)) {
        throw new WslGitSkippedError(distro, 'distro-stopped')
      }
    }
  })
}

/** Records a WSL Git failure that says the distro is gone; any other failure is left alone. */
export function noteWslGitFailure(
  options: Pick<RoutableGitOptions, 'wslDistro'>,
  error: unknown,
  now: number = Date.now()
): void {
  if (router && options.wslDistro && isWslDistroNotFoundFailure(error)) {
    missingUntil.set(distroKey(options.wslDistro), now + MISSING_DISTRO_TTL_MS)
  }
}

/** `run` after admitWslGit, recording a missing distro when WSL reports one. */
export function runAdmittedWslGit<T>(
  options: RoutableGitOptions & { admissionTier?: GitAdmissionTier },
  runGit: () => Promise<T>
): Promise<T> {
  // A WSL read whose distro may have stopped since it began starts no wsl.exe (its env probe too).
  const run = (): Promise<T> => {
    try {
      throwIfWslStopTripped()
    } catch (error) {
      return Promise.reject(error)
    }
    return runGit()
  }
  if (!router) {
    return run()
  }
  const admission = admitWslGit(options)
  const started = admission
    ? admission.then((unlessStopped) => withWslStopTripwire(unlessStopped, run))
    : run()
  return started.catch((error: unknown) => {
    noteWslGitFailure(options, error)
    throw error
  })
}
