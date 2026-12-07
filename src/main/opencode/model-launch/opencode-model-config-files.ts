import { join, resolve } from 'node:path'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { agentMcpProjectConfigLocations } from '../../mcp-servers/agent-configs/agent-mcp-config-locations'
import { ancestry } from '../../native-chat/agent-model-catalog/agent-project-model-override'

const CONFIG_NAMES = ['opencode.json', 'opencode.jsonc']

/** Config files OpenCode 1.x or 2.x merges in `directory`; their providers decide what it lists. */
export function openCodeModelConfigFiles(input: {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
}): string[] {
  const { env, homePath } = input
  const globalDirectory = resolveOpenCodeConfigDirectory(env, homePath)
  const configDirectory = env.OPENCODE_CONFIG_DIR?.trim()
  const resolvedConfigDirectory = configDirectory
    ? resolve(input.directory, configDirectory)
    : undefined
  const explicit = env.OPENCODE_CONFIG?.trim()
  const resolvedExplicit = explicit ? resolve(input.directory, explicit) : undefined
  const files = [
    // 1.x also reads config.json here, and keeps reading it when OPENCODE_CONFIG_DIR is set.
    ...['config.json', ...CONFIG_NAMES].map((name) => join(globalDirectory, name)),
    ...(resolvedConfigDirectory
      ? CONFIG_NAMES.map((name) => join(resolvedConfigDirectory, name))
      : []),
    ...(resolvedExplicit ? [resolvedExplicit] : []),
    // 1.x reads ~/.opencode even for a folder outside home.
    ...CONFIG_NAMES.map((name) => join(homePath, '.opencode', name)),
    // 2.x reads every ancestor; 1.x stops at the git root.
    ...ancestry(input.directory).flatMap((directory) =>
      agentMcpProjectConfigLocations('opencode', directory).map(({ path }) => path)
    )
  ]
  return [...new Set(files)]
}
