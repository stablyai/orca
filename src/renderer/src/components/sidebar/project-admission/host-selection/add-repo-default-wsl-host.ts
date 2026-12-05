import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { normalizeGlobalWindowsRuntimeDefault } from '../../../../../../shared/execution-host/project-runtime-preference'
import { sameWslDistroName } from '../../../../../../shared/file-access/windows-path-access'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { SidebarHostOption } from '../../worktree-list/controls/sidebar-host-options'
import { canSelectAddRepoHost } from './add-repo-host-availability'

/**
 * The WSL host Add project opens on when this computer is focused and the Windows runtime default
 * names a distro. Only a host that can take a project right now counts; otherwise Local stays.
 */
export function defaultWslHostForAddProject(
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null | undefined,
  hosts: readonly SidebarHostOption[],
  focusedHost: Pick<SidebarHostOption, 'id'> | undefined,
  isWindowsDesktop: boolean
): SidebarHostOption | undefined {
  if (!isWindowsDesktop || focusedHost?.id !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const runtimeDefault = normalizeGlobalWindowsRuntimeDefault(settings?.localWindowsRuntimeDefault)
  const distro = runtimeDefault.kind === 'wsl' ? runtimeDefault.distro : null
  if (!distro) {
    return undefined
  }
  return hosts.find(
    (host) =>
      host.wslDistro !== undefined &&
      sameWslDistroName(host.wslDistro, distro) &&
      canSelectAddRepoHost(host)
  )
}
