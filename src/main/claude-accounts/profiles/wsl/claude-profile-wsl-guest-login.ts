import { lstat } from 'node:fs/promises'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import { resolveClaudeGlobalConfigFile } from '../../../claude/configuration/claude-folder-trust-file'
import {
  readClaudeFolderLoginAsync,
  type ClaudeFolderLogin
} from '../../sign-in/claude-account-folder'

/** Claude prefers a legacy .config.json when it exists. */
export async function guestClaudeLogin(
  distro: string,
  home: string,
  configDir?: string
): Promise<ClaudeFolderLogin | null> {
  const stateFile = (exists: boolean) =>
    resolveClaudeGlobalConfigFile({
      env: { CLAUDE_CONFIG_DIR: configDir },
      homeDir: home,
      style: 'posix',
      exists: () => exists
    })
  const legacy = stateFile(true)
  const file = (await lstat(toWindowsWslPath(legacy, distro)).catch(() => null))?.isFile()
    ? legacy
    : stateFile(false)
  return readClaudeFolderLoginAsync(toWindowsWslPath(file, distro))
}
