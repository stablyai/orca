import { pickWslHostFolder } from '@/components/sidebar/project-admission/host-selection/add-repo-wsl-host-folder-picker'
import {
  getWindowsPathAccess,
  isWindowsDesktopClient
} from '@/lib/files/os-open/windows-path-access'
import { showWslHostWindowsDriveRefusal } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { windowsRuntimeDefaultWslDistro } from '../../../../shared/execution-host/windows-runtime-default-wsl-distro'
import { sameWslDistroName } from '../../../../shared/file-access/windows-path-access'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  WslHostConnectionState,
  WslHostStatus
} from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

type KnownEnvironments = readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>[]

/**
 * Where a one-click add browses. `default-host`: the default host is this server. `runtime-default`:
 * this computer is the default host, but its Windows runtime default names a distro with a WSL host.
 */
export type OneClickAddHost = {
  environmentId: string
  source: 'default-host' | 'runtime-default'
}

export type DefaultWslHostFolderPick =
  /** The host is not a WSL host this desktop can browse through Windows. */
  | { kind: 'not-wsl' }
  | { kind: 'picked'; linuxPath: string }
  /** A runtime-default pick on a Windows drive: this computer adds it, as before the mapping. */
  | { kind: 'windows-drive'; windowsPath: string }
  /** Cancelled, or refused or failed with its own message. */
  | { kind: 'none' }

/**
 * The host a one-click add browses: the default host when it is a server, else the WSL host for
 * the Windows runtime default's distro. Unlike Add project this does not wait for the host to be
 * connected (the click may wake it), but skips a failed host or one being removed.
 */
export function oneClickAddHost(
  target: RuntimeClientTarget,
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null,
  environments: KnownEnvironments,
  wslHost: {
    /** WSL hosts can connect now (server files present, not switched off). */
    connect: boolean
    statuses: Readonly<Record<string, Pick<WslHostStatus, 'state' | 'removalPending'>>>
  }
): OneClickAddHost | null {
  if (target.kind === 'environment') {
    return { environmentId: target.environmentId, source: 'default-host' }
  }
  if (!wslHost.connect) {
    return null
  }
  // A local target is this computer as the default creation host, which is what the default asks for.
  const distro = windowsRuntimeDefaultWslDistro(
    settings,
    LOCAL_EXECUTION_HOST_ID,
    isWindowsDesktopClient()
  )
  if (!distro) {
    return null
  }
  // Why: a distro path added on this computer is a `\\wsl.localhost` bridge project.
  const host = environments.find(
    (environment) =>
      environment.orcadDeployment?.kind === 'wsl' &&
      sameWslDistroName(environment.orcadDeployment.distro, distro)
  )
  const status = host ? wslHost.statuses[host.id] : undefined
  if (!host || status?.state === 'failed' || status?.removalPending) {
    return null
  }
  return { environmentId: host.id, source: 'runtime-default' }
}

/**
 * Pick a folder inside a WSL host's distro for the store's one-click add. Returns the host's
 * Linux path, never the `\\wsl.localhost` spelling Windows' picker hands back.
 */
export async function pickDefaultWslHostFolder(
  host: OneClickAddHost,
  environments: KnownEnvironments,
  hostState: WslHostConnectionState | undefined
): Promise<DefaultWslHostFolderPick> {
  const access = getWindowsPathAccess(toRuntimeExecutionHostId(host.environmentId), environments)
  if (!access) {
    return { kind: 'not-wsl' }
  }
  if (hostState !== 'ready') {
    // Why: a runtime call's wake only boots a host Orca stopped idle; one stopped from outside
    // (`wsl --terminate`) stays parked or unconnected. The click is the user's, so Start it.
    // Lazy: that module imports the store, which imports this one.
    const { startWslHostAndReloadProjects } =
      await import('@/runtime/hosts/wsl/wsl-host-user-start')
    if (!(await startWslHostAndReloadProjects(host.environmentId))) {
      return { kind: 'none' }
    }
  }
  let windowsDrivePath: string | null = null
  const linuxPath = await pickWslHostFolder(access, {
    // The host is connected by now; if the read still fails, the picker opens at the root.
    readHome: async () =>
      (await browseRuntimeServerDirectory(host.environmentId, '~')).resolvedPath,
    pickDirectory: (args) => window.api.shell.pickDirectory(args),
    onWindowsDriveRefusal: (refusal) => {
      if (host.source === 'runtime-default' && refusal.windowsPath) {
        windowsDrivePath = refusal.windowsPath
        return
      }
      showWslHostWindowsDriveRefusal(refusal)
    }
  })
  if (windowsDrivePath) {
    return { kind: 'windows-drive', windowsPath: windowsDrivePath }
  }
  return linuxPath ? { kind: 'picked', linuxPath } : { kind: 'none' }
}
