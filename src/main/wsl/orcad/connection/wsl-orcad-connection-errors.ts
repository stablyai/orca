import type { WslRunningDistrosRead } from '../../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import type { WslOrcadLaunch } from '../wsl-orcad-launch-contract'
import { noteQuotedError } from '../../../managed-server/activation/orcad-quoted-error'
import { confirmsRunning } from '../liveness/wsl-orcad-liveness-evidence'
import { offersSetAsideLeftovers, WslSetAsideRefusedError } from '../wsl-set-aside-refused-error'
import { errorMessage } from '#shared/errors/error-message'
import { wslHostStatusDetailText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { WslOrcadUnrecordedInstanceError } from '../wsl-orcad-unrecorded-instance-error'
import {
  wslConnectFailedStatus,
  type WslOrcadConnectionStatus
} from './wsl-orcad-connection-status'

type WslOrcadDeferredLaunch = Extract<WslOrcadLaunch, { outcome: 'deferred' }>

/**
 * orcad installed an update it may not activate yet (live terminals); nothing is listening. A slot
 * guard refusal behind it stays its `cause`, so retry ladders still read its verdict.
 */
export class WslOrcadLaunchDeferredError extends Error {
  constructor(readonly launch: WslOrcadDeferredLaunch) {
    super(launch.reason, launch.launchBlocked ? { cause: launch.launchBlocked } : undefined)
    this.name = 'WslOrcadLaunchDeferredError'
    noteQuotedError(this, launch.quotedError)
  }
}

/** A failed connect's status: a deferral keeps its Update/Force hints. */
export function wslConnectFailureStatus(
  error: unknown
): Extract<WslOrcadConnectionStatus, { state: 'failed' }> {
  const refused = error instanceof WslSetAsideRefusedError ? error : null
  const coded = error instanceof WslOrcadUnrecordedInstanceError ? error.coded : refused?.coded
  const failure = refused ? refused.cause : error
  const deferral = failure instanceof WslOrcadLaunchDeferredError ? failure.launch : null
  return {
    ...wslConnectFailedStatus(errorMessage(error), deferral),
    ...(coded ? { reasonCode: coded.code, reasonParams: coded.params } : {}),
    ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true as const } : {})
  }
}

/** A no-boot reconnect found the distro not confirmed running, so nothing was started. */
export class WslDistroNotRunningError extends Error {
  /**
   * A no-boot gate refused (stop fence, running re-check, or holder): that transport starts
   * nothing more (see isRemoteTransportRefusal).
   */
  readonly transportRefused = true

  constructor(distro: string) {
    super(
      `The WSL distro ${distro} isn’t running, so Orca didn’t start it for a background request.`
    )
    this.name = 'WslDistroNotRunningError'
  }
}

/**
 * A running list read past a background wsl.exe's unasked death no longer names the distro: a
 * proven stop. A fence that only heard a stop note (a guest shell's or a holder's exit) proves none.
 */
export class WslDistroConfirmedStoppedError extends WslDistroNotRunningError {
  constructor(distro: string) {
    super(distro)
    this.name = 'WslDistroConfirmedStoppedError'
  }
}

/** The distro stopped while something else the user asked for ran in it, such as a Remove. */
export class WslDistroStoppedMeanwhileError extends WslDistroConfirmedStoppedError {
  constructor(distro: string) {
    super(distro)
    this.message = wslHostStatusDetailText('distroStoppedMeanwhile', { distro }).text
    this.name = 'WslDistroStoppedMeanwhileError'
  }
}

/** The distro stopped while a set-up the user clicked ran in it; only another click starts it again. */
export class WslDistroStoppedInSetUpError extends WslDistroConfirmedStoppedError {
  constructor(distro: string) {
    super(distro)
    this.message = `${distro} stopped while Orca was setting it up. Orca starts it again only when you ask it to.`
    this.name = 'WslDistroStoppedInSetUpError'
  }
}

/** A no-boot gate couldn't read WSL's running list: nothing was started, and the verdict is open. */
export class WslDistroUnverifiableConnectError extends Error {
  constructor(distro: string) {
    super(
      `WSL didn’t answer whether ${distro} is running, so Orca didn’t start anything there yet.`
    )
    this.name = 'WslDistroUnverifiableConnectError'
  }
}

/** True only for a confirmed running read; an unreadable list throws, never reading as "not running". */
export function requireConfirmedRunning(running: WslRunningDistrosRead, distro: string): boolean {
  if (running.status !== 'confirmed') {
    throw new WslDistroUnverifiableConnectError(distro)
  }
  return confirmsRunning(running, wslDistroHolderKey(distro))
}

export class WslOrcadConnectionSupersededError extends Error {
  constructor(distro: string) {
    super(`The connection to the WSL distro ${distro} was closed while it was being opened.`)
    this.name = 'WslOrcadConnectionSupersededError'
  }
}

/** A no-boot connect re-reads the running list just before anything spawns in the distro. */
export async function assertWslDistroMayStart(
  distro: string,
  requireRunning: ((distro: string) => Promise<boolean>) | undefined,
  isCurrent: () => boolean
): Promise<void> {
  if (!requireRunning) {
    return
  }
  const running = await requireRunning(distro)
  // A close during the read supersedes this connect before it deploys anything.
  if (!isCurrent()) {
    throw new WslOrcadConnectionSupersededError(distro)
  }
  if (!running) {
    throw new WslDistroNotRunningError(distro)
  }
}

/** A launch connect (#49559) found no server installed: only the user's own Connect installs one. */
export class WslOrcadNotInstalledError extends Error {
  constructor(distro: string) {
    super(`Orca's server isn't installed in ${distro}; connect it to install it.`)
    this.name = 'WslOrcadNotInstalledError'
  }
}

/**
 * Joins a connect already in flight. A joiner that may install must not inherit the launch
 * connect's install refusal: once that refusal lands, it runs its own connect instead.
 */
export function joinUnlessRefused<T>(
  pending: Promise<T>,
  { requireInstalled }: { requireInstalled?: boolean },
  connectOwn: () => Promise<T>
): Promise<T> {
  return requireInstalled
    ? pending
    : pending.catch((error: unknown) => {
        if (error instanceof WslOrcadNotInstalledError) {
          return connectOwn()
        }
        throw error
      })
}

/** A no-boot gate refused before anything spawned: stopped, or the running list was unreadable. */
export function isNoBootRefusal(error: unknown): boolean {
  return (
    error instanceof WslDistroNotRunningError || error instanceof WslDistroUnverifiableConnectError
  )
}

/** Failures the connection's status must not report as `failed`: liveness owns those verdicts. */
export function isQuietConnectFailure(error: unknown): boolean {
  return (
    error instanceof WslOrcadConnectionSupersededError ||
    error instanceof WslOrcadNotInstalledError ||
    isNoBootRefusal(error)
  )
}
