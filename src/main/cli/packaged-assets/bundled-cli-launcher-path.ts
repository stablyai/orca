import { join } from 'node:path'
import {
  CLI_COMMAND_NAME,
  WINDOWS_CLI_COMMAND_NAME
} from '../../../shared/app-lifecycle/identity/product-identity'

export const LINUX_CLI_COMMAND_NAME = CLI_COMMAND_NAME
const WINDOWS_CLI_EXECUTABLE_NAME = WINDOWS_CLI_COMMAND_NAME.replace(/\.cmd$/, '.exe')

// Keep path-only callers independent of cli-installer's Electron dependency.
export function getBundledLauncherPath(
  platform: NodeJS.Platform,
  resourcesPath: string
): string | null {
  if (platform === 'darwin' || platform === 'linux') {
    return join(resourcesPath, 'bin', CLI_COMMAND_NAME)
  }
  if (platform === 'win32') {
    return join(resourcesPath, 'bin', WINDOWS_CLI_EXECUTABLE_NAME)
  }
  return null
}
