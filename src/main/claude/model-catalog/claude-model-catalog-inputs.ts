import { join } from 'node:path'
import { fileIdentity } from '../../native-chat/agent-model-catalog/agent-command-paths'
import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'

export async function claudeModelCatalogInputStamp(
  input: Pick<
    Parameters<typeof agentModelCatalogInputStamp>[0],
    'command' | 'prefixArgs' | 'cwd' | 'env' | 'onExecutable'
  > & {
    configDir: string
    settings: string | null | undefined
    /** Each settings text it reads, the account's file before the launch's own. */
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
    input.onExecutable?.(await fileIdentity(input.command))
    return undefined
  }
  const userSettings = join(input.configDir, 'settings.json')
  const stamp = await agentModelCatalogInputStamp({
    ...input,
    onConfigFileRead: (file, bytes) =>
      file === userSettings && input.onSettings?.(bytes.toString('utf8')),
    configFiles: [
      userSettings,
      // Gateway model discovery lists from this cache, which Claude Code rewrites on its own.
      join(input.configDir, 'cache', 'gateway-models.json')
    ],
    credentialFiles: [join(input.configDir, '.credentials.json')]
  })
  settings.forEach((text) => input.onSettings?.(text ?? ''))
  return stamp
}
