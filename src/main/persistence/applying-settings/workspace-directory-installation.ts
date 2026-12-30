import { win32 } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { withoutWin32Namespace } from '../../filesystem/win32-namespaced-project-path'
import { resolveCreatePathAlias } from '../../workspaces/creation/worktree-create-in-flight'
import { normalizeWorkspaceDirSetting } from './terminal-settings-migrations'

// Ordinary Win32 paths can alias names with trailing dots or spaces. Explicit namespaces are literal.
function installComparisonPath(directory: string): string {
  const plain = withoutWin32Namespace(directory)
  if (plain !== directory) {
    return plain
  }
  // Resolve the current drive and any dot segments before trimming individual names.
  return win32
    .resolve(directory)
    .split('\\')
    .map((part) => {
      let end = part.length
      while (end > 0 && (part[end - 1] === '.' || part[end - 1] === ' ')) {
        end--
      }
      return part.slice(0, end)
    })
    .join('\\')
}

// Windows updates replace the installation tree. The desktop backend can run from a separate exe.
function workspaceAndInstallPaths(directory: string) {
  if (process.platform !== 'win32' || !win32.isAbsolute(directory) || !hasAppEnvironment()) {
    return
  }
  const app = getAppEnvironment()
  if (!app.isPackaged()) {
    return
  }
  const bundle = win32.normalize(withoutWin32Namespace(app.getAppPath()))
  if (!bundle.toLowerCase().endsWith('\\resources\\app.asar')) {
    return
  }
  const install = installComparisonPath(win32.dirname(win32.dirname(bundle)))
  if (install === win32.parse(install).root) {
    return
  }
  return { install, workspace: installComparisonPath(directory) }
}

function checkLocation(install: string, workspace: string): void {
  if (isPathInsideOrEqual(install, workspace)) {
    throw new Error(
      "Choose a workspace directory outside Orca's installation folder. Updates replace its contents."
    )
  }
}

// Store writes are synchronous. Keep the spelling check even when the folder cannot be resolved.
export function assertWorkspaceOutsideInstall(directory: string): void {
  const paths = workspaceAndInstallPaths(directory)
  if (paths) {
    checkLocation(paths.install, paths.workspace)
  }
}

export async function assertWorkspaceAliasOutsideInstall(
  value: string,
  current: string
): Promise<void> {
  const { workspaceDir } = normalizeWorkspaceDirSetting({ workspaceDir: value })
  if (!workspaceDir || workspaceDir === current) {
    return
  }
  const paths = workspaceAndInstallPaths(workspaceDir)
  if (!paths) {
    return
  }
  // Match the store guard before a durable write, even if a junction points out of the install.
  checkLocation(paths.install, paths.workspace)
  // Never probe UNC or WSL shares to validate a local installation.
  if (paths.workspace.startsWith('\\\\') || paths.install.startsWith('\\\\')) {
    return
  }
  // Resolve 8.3 names and junctions in the existing parents, even before the leaf is created.
  const [install, workspace] = await Promise.all([
    resolveCreatePathAlias(paths.install),
    resolveCreatePathAlias(paths.workspace)
  ])
  checkLocation(install, workspace)
}
