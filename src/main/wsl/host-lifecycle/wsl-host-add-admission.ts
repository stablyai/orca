/** Why a distro cannot be added as a WSL host, decided before anything runs in it. */
import type {
  WslHostAddFailureKind,
  WslHostAddResult
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  wslHostAddRefusalText,
  type WslHostAddRefusalCode,
  type WslHostCopyParams
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { RelayedClientAudience } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import type { WslHostDistroCandidate } from './wsl-host-distro-list'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { wslBridgeOffline } from './wsl-bridge-offline'
import {
  WslDistroNotRunningError,
  WslDistroUnverifiableConnectError
} from '../orcad/wsl-orcad-connection-errors'

type WslHostAddRefusal = Extract<WslHostAddResult, { ok: false }>

/** A refusal whose English `message` and translation code come from one table. */
export function wslHostAddRefusal(
  kind: WslHostAddFailureKind,
  code: WslHostAddRefusalCode,
  params?: WslHostCopyParams
): WslHostAddRefusal {
  const { text, code: errorCode, params: errorParams } = wslHostAddRefusalText(code, params)
  return { ok: false, kind, message: text, errorCode, ...(errorParams ? { errorParams } : {}) }
}

/** What a no-boot step of an Add found instead of a running distro; null for any other error. */
export function wslHostAddNotStartedRefusal(
  error: unknown,
  distro: string
): WslHostAddRefusal | null {
  if (error instanceof WslDistroNotRunningError) {
    return wslHostAddRefusal('distro-stopped', 'distroStopped', { distro })
  }
  return error instanceof WslDistroUnverifiableConnectError
    ? wslHostAddRefusal('failed', 'distroUnverifiable', { distro })
    : null
}

export const WSL_HOST_REMOVING_MESSAGE = 'This WSL host is being removed.'

export function wslHostNotConnectedMessage(distro: string): string {
  return `The WSL host ${distro} isn’t connected. If it’s stopped, click Start; otherwise open one of its projects or connect it in Settings → Remote Orca Servers.`
}

/** Shown on a relayed client once a stop is confirmed: only the desktop starts a distro. */
export function wslHostStoppedForPhoneMessage(
  distro: string,
  audience: RelayedClientAudience = 'phone'
): string {
  return audience === 'computer'
    ? `The WSL host ${distro} is stopped. To start it, click Start or open a new terminal in one of its projects on the computer it runs on.`
    : `The WSL host ${distro} is stopped. To start it, click Start or open a new terminal in one of its projects on your computer.`
}

/** Shown on a relayed client while WSL hosts are switched off, or this one is being removed. */
export function wslHostHiddenFromPhoneMessage(
  distro: string,
  audience: RelayedClientAudience = 'phone'
): string {
  return audience === 'computer'
    ? `The WSL host ${distro} is turned off or being removed on the computer it runs on.`
    : `The WSL host ${distro} is turned off or being removed on your computer.`
}

/** Shown on a relayed client while the desktop can't confirm the host runs (starting, reconnecting). */
export function wslHostUnavailableForPhoneMessage(
  distro: string,
  audience: RelayedClientAudience = 'phone'
): string {
  return audience === 'computer'
    ? `The WSL host ${distro} isn’t available from this computer right now. On the computer it runs on, click Start if it’s stopped; otherwise open one of its projects to connect it.`
    : `The WSL host ${distro} isn’t available from your phone right now. On your computer, click Start if it’s stopped; otherwise open one of its projects to connect it.`
}

export function wslHostRemovalPendingMessage(distro: string): string {
  return `Orca didn’t finish removing the WSL host ${distro}. Remove it again in Settings → Remote Orca Servers, or connect it to keep it.`
}

/**
 * Why a saved host can't run now. The WSL hosts setting governs new work only (Stage 1): with it
 * off, saved hosts keep serving their projects, as in serve-only. Once the bridge is offline,
 * off means off: every connect is refused, the user's own Connect included.
 */
/** With the bridge offline, the switch off refuses every connect and runtime call. */
export function wslHostSwitchedOffRefusal(gate: {
  isEnabled: () => boolean
}): WslHostAddRefusal | null {
  return wslBridgeOffline() && !gate.isEnabled() ? wslHostAddRefusal('disabled', 'turnedOff') : null
}

export function wslHostRunRefusal(gate: {
  hasServerFiles: () => boolean
  isEnabled: () => boolean
}): WslHostAddRefusal | null {
  const switchedOff = wslHostSwitchedOffRefusal(gate)
  if (switchedOff) {
    return switchedOff
  }
  // Reject missing packaged templates before the deploy emits an opaque deep failure.
  return gate.hasServerFiles()
    ? null
    : wslHostAddRefusal('server-files-missing', 'serverFilesMissing')
}

/** Why a new host can't be added now: the setting is off, or no saved host could run either. */
export function wslHostNewWorkRefusal(gate: {
  isEnabled: () => boolean
  hasServerFiles: () => boolean
}): WslHostAddRefusal | null {
  return gate.isEnabled() ? wslHostRunRefusal(gate) : wslHostAddRefusal('disabled', 'turnedOff')
}

export function sameWslDistro(left: string, right: string): boolean {
  return wslDistroHolderKey(left) === wslDistroHolderKey(right)
}

/** The candidate to add, or why not; a stopped distro needs the user's explicit start. */
export function admitWslHostDistro(args: {
  requested: string
  candidates: readonly WslHostDistroCandidate[]
  alreadyAdded: (distro: string) => boolean
  startIfStopped: boolean
}): { distro: WslHostDistroCandidate } | WslHostAddRefusal {
  const distro = args.candidates.find((candidate) => sameWslDistro(candidate.name, args.requested))
  if (!distro) {
    // An unreadable registry lists nothing; "not installed" would send the user to reinstall a working distro.
    if (args.candidates.length === 0) {
      return wslHostAddRefusal('failed', 'distroListUnavailable')
    }
    return wslHostAddRefusal('failed', 'notRegistered', { distro: args.requested })
  }
  if (distro.version === 1) {
    return wslHostAddRefusal('unsupported-wsl1', 'wsl1', { distro: distro.name })
  }
  if (args.alreadyAdded(distro.name)) {
    return wslHostAddRefusal('already-added', 'alreadyAdded', { distro: distro.name })
  }
  if (distro.state === 'stopped' && !args.startIfStopped) {
    return wslHostAddRefusal('distro-stopped', 'distroStopped', { distro: distro.name })
  }
  // Adding may start it, so a distro WSL couldn't vouch for needs the same explicit start.
  if (distro.state === 'unverifiable' && !args.startIfStopped) {
    return wslHostAddRefusal('failed', 'distroUnverifiable', { distro: distro.name })
  }
  return { distro }
}
