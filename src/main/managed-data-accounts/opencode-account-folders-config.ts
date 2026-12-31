import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  OPENCODE_ACCOUNT_FOLDERS_ENV,
  removeOpenCodeAccountFolders,
  userOpenCodeConfigPath,
  type OpenCodeAccountFolders
} from '#shared/agent-launch/environment/opencode-account-folders-environment'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import { getOpenCodeAccountFoldersPluginSource } from './opencode-account-folders-plugin-source'

// Null until the files are in place; accounts still start without them, as before.
let preparedConfigPath: string | null = null

/** Awaited at app start, before any terminal or chat can start, so a start only names the file. */
export async function prepareOpenCodeAccountFolders(): Promise<void> {
  preparedConfigPath = null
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
    await mkdir(join(root, 'plugin'), { recursive: true })
    for (const [path, content] of Object.entries(files)) {
      if ((await readFile(path, 'utf8').catch(() => null)) !== content) {
        await writePluginFileAtomically(path, content)
      }
    }
    preparedConfigPath = configPath
  } catch (error) {
    console.warn('[opencode] Could not write the account folders config:', error)
  }
}

/** OpenCode 1 before 1.18.20 refuses a config with `plugins`, so only a known 2.x launch keeps it. */
export function keepAccountFoldersOnlyForOpenCode2(
  environment: Record<string, string>,
  agent: unknown
): void {
  if (agent !== 'opencode2' && environment.ORCA_OPENCODE_PLUGIN_API !== 'v2') {
    removeOpenCodeAccountFolders(environment)
  }
}

/** Keeps the account's folders to OpenCode itself; what it starts gets the ones in `user`. */
export function applyOpenCodeAccountFolders(
  environment: Record<string, string>,
  account: Readonly<Record<string, string>>,
  user: Readonly<Record<string, string | undefined>>
): void {
  const configPath = preparedConfigPath
  if (!configPath || userOpenCodeConfigPath(user)) {
    return
  }
  environment.OPENCODE_CONFIG = configPath
  environment[OPENCODE_ACCOUNT_FOLDERS_ENV] = JSON.stringify({
    configPath,
    accountDataHome: account.XDG_DATA_HOME,
    accountStateHome: account.XDG_STATE_HOME,
    userDataHome: readEnvironmentVariable(user, 'XDG_DATA_HOME') ?? null,
    userStateHome: readEnvironmentVariable(user, 'XDG_STATE_HOME') ?? null,
    userDatabase: readEnvironmentVariable(user, 'OPENCODE_DB') ?? null
  } satisfies OpenCodeAccountFolders)
}
