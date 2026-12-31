import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { claudeWindowsLoginFingerprint } from '../../claude-accounts/runtime-auth/claude-windows-credentials'
import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'

export async function claudeModelCatalogInputStamp(
  input: Pick<
    Parameters<typeof agentModelCatalogInputStamp>[0],
    'command' | 'prefixArgs' | 'cwd' | 'env' | 'onExecutable'
  > & {
    configDir: string
    settings: string | null | undefined
    /** Each settings text, the account's file before the launch's own; empty for a file it can't read. */
    onSettings?: (text: string) => void
  }
): Promise<string | undefined> {
  const settings = input.settings === undefined ? [] : [input.settings]
  const prefix = input.prefixArgs ?? []
  for (const [index, arg] of prefix.entries()) {
    if (arg === '--settings') {
      settings.push(prefix[index + 1] ?? null)
    } else if (arg.startsWith('--settings=')) {
      settings.push(arg.slice('--settings='.length))
    }
  }
  // Inline settings are already captured by the invocation identity. File contents can change separately.
  if (
    settings.some((value) => {
      const text = value?.trim() ?? ''
      return !text.startsWith('{') || !text.endsWith('}')
    })
  ) {
    return undefined
  }
  const userSettings = join(input.configDir, 'settings.json')
  let read = false
  const stamp = await agentModelCatalogInputStamp({
    ...input,
    onConfigFileRead: (file, bytes) => {
      if (file === userSettings) {
        read = true
        input.onSettings?.(bytes.toString('utf8'))
      }
    },
    configFiles: [
      userSettings,
      // Gateway model discovery lists from this cache, which Claude Code rewrites on its own.
      join(input.configDir, 'cache', 'gateway-models.json')
    ],
    credentialFiles: [join(input.configDir, '.credentials.json')]
  })
  if (!read && (await stat(userSettings).catch((error) => error.code !== 'ENOENT'))) {
    input.onSettings?.('')
  }
  settings.forEach((text) => input.onSettings?.(text ?? ''))
  const login = await claudeWindowsLoginFingerprint({
    credentialsFileConfigDir: input.configDir,
    keychainConfigDir: readEnvironmentVariable(input.env, 'CLAUDE_CONFIG_DIR'),
    launchEnv: async () => input.env
  })
  return login ? createHash('sha256').update(`${stamp}\0${login}`).digest('hex') : stamp
}
