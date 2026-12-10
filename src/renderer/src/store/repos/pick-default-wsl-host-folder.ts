import { pickWslHostFolder } from '@/components/sidebar/project-admission/host-selection/add-repo-wsl-host-folder-picker'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { showWslHostWindowsDriveRefusal } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'

export type DefaultWslHostFolderPick =
  /** The default host is not a WSL host this desktop can browse through Windows. */
  | { kind: 'not-wsl' }
  /** Cancelled, or refused with its own message. */
  | { kind: 'none' }
  | { kind: 'picked'; linuxPath: string }

/**
 * Pick a folder inside a WSL host's distro for the store's one-click add. Returns the host's
 * Linux path, never the `\\wsl.localhost` spelling Windows' picker hands back.
 */
export async function pickDefaultWslHostFolder(
  environmentId: string,
  environments: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>[]
): Promise<DefaultWslHostFolderPick> {
  const access = getWindowsPathAccess(toRuntimeExecutionHostId(environmentId), environments)
  if (!access) {
    return { kind: 'not-wsl' }
  }
  const linuxPath = await pickWslHostFolder(access, {
    // Runs on the user's click, so it may wake an idle-stopped host; a failure opens at the root.
    readHome: async () => (await browseRuntimeServerDirectory(environmentId, '~')).resolvedPath,
    pickDirectory: (args) => window.api.shell.pickDirectory(args),
    onWindowsDriveRefusal: showWslHostWindowsDriveRefusal
  })
  return linuxPath ? { kind: 'picked', linuxPath } : { kind: 'none' }
}
