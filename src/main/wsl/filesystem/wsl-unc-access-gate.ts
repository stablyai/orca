import { AsyncLocalStorage } from 'node:async_hooks'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  isWslUserActFor,
  runAsWslUserAct as runScopedWslUserAct
} from '../discovery/wsl-user-act-scope'
import {
  noteWslDistroWoken,
  wasWslDistroMayHaveStoppedSince
} from '../discovery/wsl-background-distro-gate'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'
import { releaseWslDistroWorkAfterAct } from '../discovery/wsl-distro-act-release'
import { wslMappedDriveDistroForPath } from './wsl-mapped-drive-last-known-read'
import {
  recheckWslMappedDriveFromGate,
  refreshWslMappedDriveFromGate,
  type WslDriveWake
} from './wsl-mapped-drive-gate-checks'
import { blockedWslDistroForPath, type BlockedWslDistro } from './wsl-path-blocked-distro'
import { localGitRuntimeDistro } from '../../git/command-runner/host-routing/local-git-runtime-router'
import {
  assertWslBridgePathOnline,
  WslBridgeOfflineError
} from '../host-lifecycle/wsl-bridge-offline'

export {
  assertWslBridgePathOnline,
  WslBridgeOfflineError
} from '../host-lifecycle/wsl-bridge-offline'

export {
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS,
  type BlockedWslDistro
} from './wsl-path-blocked-distro'

/**
 * Runs a user act on `distro`. When it settles, even by throwing, background reads stop trusting a
 * "stopped" read taken before it: the act may have started the distro.
 */
export function runAsWslUserAct<T>(
  distro: string | null | readonly (string | null)[],
  act: () => Promise<T>,
  options?:
    | (() => boolean)
    | {
        didStart?: () => boolean
        defaultDistro?: string
        requireLaunch?: boolean
      }
): Promise<T> {
  const normalized = typeof options === 'function' ? { didStart: options } : options
  return runScopedWslUserAct(distro, act, { onSettled: noteWslDistroWoken, ...normalized })
}

export class WslDistroStoppedError extends Error {
  readonly code = 'WSL_DISTRO_STOPPED'

  constructor(
    readonly distro: string,
    options: { retryStartsIt?: boolean } = {}
  ) {
    super(wslDistroStoppedMessage(distro, options.retryStartsIt))
    this.name = 'WslDistroStoppedError'
  }
}

export class WslDistroUnverifiableError extends Error {
  readonly code = 'WSL_DISTRO_UNVERIFIABLE'

  constructor(readonly distro: string) {
    super(wslDistroUnverifiableMessage(distro))
    this.name = 'WslDistroUnverifiableError'
  }
}

export function isWslDistroRefusal(
  error: unknown
): error is WslDistroStoppedError | WslDistroUnverifiableError {
  return error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError
}

/**
 * The distro a touch of `path` (or Git run for it) would run in; null off Windows or for a host path.
 * A drive letter mapped to a distro share is that distro: Windows boots it to serve any read.
 */
export function wslDistroForPath(path: string, wslDistro?: string | null): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  const pathDistro = parseWslUncPath(path)?.distro ?? wslMappedDriveDistroForPath(path)
  if (!pathDistro) {
    // A drive saved as outside WSL (or unknown) may have been remapped into it since.
    recheckWslMappedDriveFromGate(path)
  }
  return pathDistro ?? wslDistro ?? null
}

/**
 * Every distro the gates check for `path`: the one its (mapped) path lives in and the one its Git
 * runs in. A user act on the path covers both, or its scan stops on the one it left out.
 */
export function wslDistrosForPath(path: string, wslDistro?: string | null): string[] {
  const distros = [wslDistroForPath(path), wslDistro ?? null].filter((distro): distro is string =>
    Boolean(distro)
  )
  return [...new Set(distros)]
}

/**
 * The distro the project-runtime router runs `path`'s Git in (a `C:\` WSL-runtime project), or null.
 * A path-only gate misses it, since the path names no distro; Git would still boot it (32e804dd6f9).
 */
export function wslGitRuntimeDistro(path: string): string | null {
  // A path already in a distro runs its Git there; the router could stat that stopped share.
  if (parseWslUncPath(path) || wslMappedDriveDistroForPath(path)) {
    return null
  }
  return localGitRuntimeDistro(path) ?? null
}

/** wslDistroForPath for a gate before Git: also the distro the router runs the path's Git in. */
export function wslGitDistroForPath(path: string): string | null {
  return wslDistroForPath(path, wslGitRuntimeDistro(path))
}

/** blockedWslDistroForPath for a gate before Git: also checks the distro the path's Git runs in. */
export function blockedWslGitForPath(
  path: string,
  options?: Parameters<typeof blockedWslDistroForPath>[2]
): Promise<BlockedWslDistro | null> {
  return blockedWslDistroForPath(path, wslGitRuntimeDistro(path), options)
}

type PassiveWslRead = { retryStartsIt?: boolean }
const passiveRead = new AsyncLocalStorage<PassiveWslRead>()

/** Set inside a guarded read that isn't a user act: links it follows must not start a distro either. */
export function passiveWslRead(): PassiveWslRead | undefined {
  return passiveRead.getStore()
}

/**
 * Refuses a background touch of a stopped (or unverifiable) distro's UNC path. `wake` is a user act:
 * it may boot the distro, and its success proves the distro runs so work waiting on it resumes.
 * `wslDistro` covers a host path whose Git or gh runs in that distro.
 */
export async function guardWslUncPathAccess<T>(
  path: string,
  access: () => Promise<T>,
  options: {
    wake?: boolean
    wslDistro?: string | null
    retryStartsIt?: boolean
    admission?: WslDriveWake
    didStart?: () => boolean
  } = {}
): Promise<T> {
  assertWslBridgePathOnline(path)
  if (options.wake) {
    const wake = options.admission
    try {
      await refreshWslMappedDriveFromGate(path, wake)
      const actStartedAt = performance.now()
      const result = await passiveRead.exit(() =>
        runAsWslUserAct(wslDistrosForPath(path, options.wslDistro), access, options.didStart)
      )
      noteWslDistroWokenForPath(path, options.wslDistro, actStartedAt)
      return result
    } finally {
      // A drive lookup can boot WSL even when cancellation prevents the subsequent read.
      if (wake?.lookup && options.didStart?.() === false) {
        void wake.lookup.then((result) => {
          if (result?.distro && !wasWslDistroMayHaveStoppedSince(result.distro, result.at)) {
            noteWslDistroWoken(result.distro)
            signalWslDistroLaunched(result.distro)
          }
        })
      }
    }
  }
  const { retryStartsIt } = options
  await waitForPromiseWithSignal(
    assertWslUncPathRunning(path, options.wslDistro, { retryStartsIt }),
    options.admission?.signal
  )
  return passiveRead.run({ retryStartsIt }, access)
}

/**
 * A user act's touch of `path` (or its Git), begun at `actStartedAt`, succeeded: its distro runs
 * now, so waiting work resumes.
 */
export function noteWslDistroWokenForPath(
  path: string,
  wslDistro: string | null | undefined,
  actStartedAt: number
): void {
  const distros = wslDistrosForPath(path, wslDistro)
  for (const distro of distros) {
    if (!wasWslDistroMayHaveStoppedSince(distro, actStartedAt)) {
      noteWslDistroWoken(distro, actStartedAt)
    }
    releaseWslDistroWorkAfterAct(distro, actStartedAt)
  }
}

/**
 * For background work that passed the gate for `path` and then touches its share several times:
 * the returned check throws once any of its distros may have stopped since. A read begun before a
 * `wsl --terminate` must not keep touching the share: a 9P touch after the stop boots it again.
 * A user act may start the distro, so a check made inside one for that distro never throws.
 */
export function wslStopTripwireForPath(path: string, wslDistro?: string | null): () => void {
  const distros = wslDistrosForPath(path, wslDistro)
  if (distros.length === 0) {
    return () => {}
  }
  const since = performance.now()
  return () => {
    const stopped = distros.find(
      (distro) => !isWslUserActFor(distro) && wasWslDistroMayHaveStoppedSince(distro, since)
    )
    if (stopped) {
      // Background work refused: a retry would be background work too, so it starts nothing.
      throw new WslDistroStoppedError(stopped, { retryStartsIt: false })
    }
  }
}

/** Throws when a background touch of `path` (or its Git) would boot a distro, or WSL can't say it won't.
 *  `fresh`: only a running-list read started now counts, never one trusted from the last 15 s.
 *  `leaseMs`: trusts one only this long instead. */
export async function assertWslUncPathRunning(
  path: string,
  wslDistro?: string | null,
  options: { fresh?: boolean; leaseMs?: number; retryStartsIt?: boolean } = {}
): Promise<void> {
  const blocked = await blockedWslDistroForPath(
    path,
    wslDistro,
    options.fresh ? { leaseMs: 0, fresh: true } : { leaseMs: options.leaseMs }
  )
  if (blocked) {
    throw wslBlockedDistroError(blocked, options)
  }
}

/** The refusal a background touch of a blocked distro's path reports. */
export function wslBlockedDistroError(
  blocked: BlockedWslDistro,
  options: { retryStartsIt?: boolean } = {}
): Error {
  if (blocked.state === 'offline') {
    return new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
  }
  return blocked.state === 'stopped'
    ? new WslDistroStoppedError(blocked.distro, options)
    : new WslDistroUnverifiableError(blocked.distro)
}
