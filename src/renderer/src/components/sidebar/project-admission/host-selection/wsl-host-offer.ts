import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  listWslHostWindowsPathAccess,
  type WslHostWindowsPathAccess
} from '@/lib/files/os-open/windows-path-access'
import { wslHostsAvailable } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { routeSidebarProjectDrop } from '../drop/sidebar-project-drop'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

export type WslHostOfferGate = {
  /** WSL hosts can take new work here: Windows (or its e2e fake), gate open, server files shipped. */
  gateOpen: boolean
  /** The WSL hosts switch is on. */
  settingOn: boolean
  dismissed: boolean
}

/** The distro a `\\wsl.localhost\<distro>\…` or `\\wsl$\<distro>\…` path names; never asks WSL. */
export function wslHostOfferDistro(path: string): string | null {
  return parseWslUncPath(path)?.distro ?? null
}

// Offered with the setting off too: an unhosted distro would otherwise land on the legacy bridge.
// With it on, an old "Add on this computer" no longer opts every later add into the bridge:
// each add still offers the host, and "Add on this computer" keeps that one project on Windows.
export function shouldOfferWslHost(gate: WslHostOfferGate): boolean {
  return gate.gateOpen && (gate.settingOn || !gate.dismissed)
}

export function readWslHostOfferGate(
  state: Pick<AppState, 'wslHostsAcceptNewWork' | 'wslHostServerFiles'> & {
    settings: Pick<GlobalSettings, 'experimentalWslHosts' | 'wslHostOfferDismissed'> | null
  }
): WslHostOfferGate {
  return {
    gateOpen:
      wslHostsAvailable() && state.wslHostsAcceptNewWork && state.wslHostServerFiles !== 'missing',
    settingOn: isWslHostsSettingOn(state.settings),
    dismissed: state.settings?.wslHostOfferDismissed === true
  }
}

/** The distro to offer for `path`, or null where the add goes ahead as before. */
export function wslHostOfferFor(path: string, gate: WslHostOfferGate): string | null {
  return shouldOfferWslHost(gate) ? wslHostOfferDistro(path) : null
}

export type ExistingWslHostOffer = { hostId: ExecutionHostId; linuxPath: string; distro: string }

/** Saved WSL hosts that can take new projects: available here and the setting on. */
export function readExistingWslHosts(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments'>
): WslHostWindowsPathAccess[] {
  return wslHostsAvailable()
    ? listWslHostWindowsPathAccess(state.runtimeEnvironments, isWslHostsSettingOn(state.settings))
    : []
}

/** The saved host already running `path`'s distro, which a sidebar drop would add it on. */
export function existingWslHostOfferFor(
  path: string,
  hosts: readonly WslHostWindowsPathAccess[]
): ExistingWslHostOffer | null {
  // Same routing as a drop, so a `\\wsl.localhost\<distro>\mnt\c\…` folder stays on Windows.
  const route = routeSidebarProjectDrop({ path, focusedRuntimeId: null, wslHosts: hosts })
  if (route.kind !== 'wsl-host') {
    return null
  }
  const host = hosts.find((entry) => toRuntimeExecutionHostId(entry.environmentId) === route.hostId)
  return host
    ? { hostId: route.hostId, linuxPath: route.linuxPath, distro: host.access.wslDistro }
    : null
}
