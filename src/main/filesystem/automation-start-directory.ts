import { join, posix } from 'node:path'
import { normalizeAutomationStartDir } from '../../shared/automations/launch/automation-start-directory'
import { parseWslUncPath, wslUncPathToLinux } from '../../shared/file-access/wsl-paths'
import { realpathAcrossWslDriveMount, windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { statWithoutArchiveLock } from './asar-transparent-fs'
import { isDescendantOrEqualAsync } from './local-file-io/filesystem-path-containment'

export class AutomationStartDirectoryError extends Error {
  /** The checkout a new-per-run launch had already created. */
  readonly workspaceId?: string

  constructor(message: string, options?: ErrorOptions & { workspaceId?: string }) {
    super(message, options)
    this.workspaceId = options?.workspaceId
  }
}

export async function isWithinAutomationWorkspace(target: string, root: string): Promise<boolean> {
  const guest = parseWslUncPath(root)
  if (!guest) {
    return isDescendantOrEqualAsync(target, root)
  }
  const guestTarget = wslUncPathToLinux(target, guest.distro)
  if (guestTarget === null) {
    return false
  }
  // The UNC server and distro names fold case. The guest's directory names keep it.
  const descent = posix.relative(guest.linuxPath, guestTarget)
  return descent !== '..' && !descent.startsWith('../') && !posix.isAbsolute(descent)
}

export async function resolveAutomationStartDirectory(
  workspacePath: string,
  startDir: string,
  connectionId?: string | null
): Promise<string> {
  if (connectionId) {
    throw new AutomationStartDirectoryError(
      'An automation start folder requires an execution host running Orca.'
    )
  }
  const relative = normalizeAutomationStartDir(startDir)
  const candidate = relative ? join(workspacePath, relative) : workspacePath
  const [root, resolved] = await Promise.all([
    realpathAcrossWslDriveMount(workspacePath),
    realpathAcrossWslDriveMount(candidate)
  ]).catch((cause: unknown) => {
    throw new AutomationStartDirectoryError(
      `Could not open automation start folder "${startDir}" in the workspace.`,
      { cause }
    )
  })
  if (!(await isWithinAutomationWorkspace(resolved, root))) {
    throw new AutomationStartDirectoryError(
      `Automation start folder "${startDir}" is outside the workspace.`
    )
  }
  const entry = await statWithoutArchiveLock(windowsFsPath(resolved)).catch((cause: unknown) => {
    throw new AutomationStartDirectoryError(
      `Could not read automation start folder "${startDir}".`,
      { cause }
    )
  })
  if (!entry.isDirectory()) {
    throw new AutomationStartDirectoryError(
      `Automation start folder "${startDir}" is not a directory.`
    )
  }
  // Keep the execution host's path spelling, including a WSL UNC root.
  return candidate
}
