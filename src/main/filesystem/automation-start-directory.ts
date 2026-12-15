import { join } from 'node:path'
import { normalizeAutomationStartDir } from '../../shared/automations/launch/automation-start-directory'
import { realpathAcrossWslDriveMount, windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { statWithoutArchiveLock } from './asar-transparent-fs'
import { isDescendantOrEqualAsync } from './local-file-io/filesystem-path-containment'

export class AutomationStartDirectoryError extends Error {}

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
  if (!(await isDescendantOrEqualAsync(resolved, root))) {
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
