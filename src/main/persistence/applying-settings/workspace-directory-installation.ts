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

function refuseInsideInstall(install: string, workspace: string): void {
  if (isPathInsideOrEqual(install, workspace)) {
    throw new Error('workspace_directory_inside_installation')
  }
}

async function assertWorkspaceOutsideInstall(value: string, saved: string): Promise<void> {
  const { workspaceDir } = normalizeWorkspaceDirSetting({ workspaceDir: value })
  if (!workspaceDir || workspaceDir === saved) {
    return
  }
  const paths = workspaceAndInstallPaths(workspaceDir)
  if (!paths) {
    return
  }
  // An update also deletes a junction in the install folder that points out of it.
  refuseInsideInstall(paths.install, paths.workspace)
  // Never probe UNC or WSL shares to validate a local installation.
  if (paths.workspace.startsWith('\\\\') || paths.install.startsWith('\\\\')) {
    return
  }
  // Resolves 8.3 names and junctions, even before the leaf exists.
  const [install, workspace] = await Promise.all([
    resolveCreatePathAlias(paths.install),
    resolveCreatePathAlias(paths.workspace)
  ])
  refuseInsideInstall(install, workspace)
}

let requested = 0
let accepted = 0

/** Throws for a directory inside the installation; false means a newer directory was already accepted. */
export async function acceptWorkspaceDirectory(value: string, saved: string): Promise<boolean> {
  const order = ++requested
  await assertWorkspaceOutsideInstall(value, saved)
  if (order < accepted) {
    return false
  }
  accepted = order
  return true
}
