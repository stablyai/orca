import { join } from 'node:path'
import {
  OPENCODE_ACCOUNT_FOLDERS_ENV,
  userOpenCodeConfigPath,
  type OpenCodeAccountFolders
} from '#shared/agent-launch/environment/opencode-account-folders-environment'
import { writeOverlayOpenCodePluginAtomically } from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { readOpenCodeFile } from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getOpenCodeAccountFoldersPluginSource } from './opencode-account-folders-plugin-source'

/** Null when it can't be written: the account still starts, only without the user's folders restored. */
function writeAccountFoldersConfig(): string | null {
  try {
    const root = join(getAppEnvironment().getPath('userData'), 'opencode-account-folders')
    const configPath = join(root, 'opencode.json')
    const files = {
      [join(root, 'plugin', 'server.js')]: getOpenCodeAccountFoldersPluginSource(),
      [join(root, 'plugin', 'package.json')]: `${JSON.stringify({
        name: 'orca-opencode-account-folders',
        type: 'module',
        exports: { './server': './server.js' }
      })}\n`,
      [configPath]: `${JSON.stringify({ plugins: ['./plugin'] })}\n`
    }
    for (const [path, content] of Object.entries(files)) {
      if (readOpenCodeFile(path) !== content) {
        writeOverlayOpenCodePluginAtomically(path, content)
      }
    }
    return configPath
  } catch (error) {
    console.warn('[opencode] Could not write the account folders config:', error)
    return null
  }
}

/** Keeps the account's folders to OpenCode itself; what it starts gets the ones in `user`. */
export function applyOpenCodeAccountFolders(
  environment: Record<string, string>,
  account: Readonly<Record<string, string>>,
  user: Readonly<Record<string, string | undefined>>
): void {
  if (userOpenCodeConfigPath(user)) {
    return
  }
  const configPath = writeAccountFoldersConfig()
  if (!configPath) {
    return
  }
  environment.OPENCODE_CONFIG = configPath
  environment[OPENCODE_ACCOUNT_FOLDERS_ENV] = JSON.stringify({
    configPath,
    accountDataHome: account.XDG_DATA_HOME,
    accountStateHome: account.XDG_STATE_HOME,
    userDataHome: user.XDG_DATA_HOME ?? null,
    userStateHome: user.XDG_STATE_HOME ?? null,
    userDatabase: user.OPENCODE_DB ?? null
  } satisfies OpenCodeAccountFolders)
}
