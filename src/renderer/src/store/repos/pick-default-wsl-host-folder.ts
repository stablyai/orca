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
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

type KnownEnvironments = readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>[]

export type DefaultWslHostFolderPick =
  /** The host is not a WSL host this desktop can browse through Windows. */
  | { kind: 'not-wsl' }
  | { kind: 'picked'; linuxPath: string }
  /** Cancelled, or refused with its own message. */
  | { kind: 'none' }

/**
 * The host a one-click add browses: the default host when it is a server, else the WSL host for
 * the Windows runtime default's distro, as Add project does. Without that host, this computer.
 */
export function oneClickAddEnvironmentId(
  target: RuntimeClientTarget,
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null,
  environments: KnownEnvironments,
  /** WSL hosts can connect now (server files present, not switched off); else Add project stays local too. */
  wslHostsConnect: boolean
): string | null {
  if (target.kind === 'environment') {
    return target.environmentId
  }
  if (!wslHostsConnect) {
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
  return host?.id ?? null
}

/**
 * Pick a folder inside a WSL host's distro for the store's one-click add. Returns the host's
 * Linux path, never the `\\wsl.localhost` spelling Windows' picker hands back.
 */
export async function pickDefaultWslHostFolder(
  environmentId: string,
  environments: KnownEnvironments
): Promise<DefaultWslHostFolderPick> {
  const access = getWindowsPathAccess(toRuntimeExecutionHostId(environmentId), environments)
  if (!access) {
    return { kind: 'not-wsl' }
  }
  const linuxPath = await pickWslHostFolder(access, {
    // Reads only a running host: it wakes a stopped one only while the click's gesture is
    // active and this host owns the focused workspace. Otherwise the picker opens at the root.
    readHome: async () => (await browseRuntimeServerDirectory(environmentId, '~')).resolvedPath,
    pickDirectory: (args) => window.api.shell.pickDirectory(args),
    onWindowsDriveRefusal: showWslHostWindowsDriveRefusal
  })
  return linuxPath ? { kind: 'picked', linuxPath } : { kind: 'none' }
}
