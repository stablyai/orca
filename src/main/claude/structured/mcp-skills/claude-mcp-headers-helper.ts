import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { isAbsolute } from 'node:path'
import { asPlainRecord } from '#shared/validation/plain-record'
import {
  claudeFolderMcpConfig,
  readClaudeManagedMcpConfig,
  readClaudePluginMcpServers,
  readClaudeProjectMcpServers,
  readClaudeUserMcpConfig
} from '../../configuration/claude-mcp-config-files'

export type ClaudeMcpLaunch = {
  cwd: string
  env: NodeJS.ProcessEnv
  mcpServers?: Readonly<Record<string, unknown>>
  plugins?: readonly unknown[]
}

const usesHelper = (definition: unknown) => 'headersHelper' in (asPlainRecord(definition) ?? {})

function pluginDirectories(plugins: readonly unknown[] = []) {
  const dirs = new Map<string, unknown>()
  for (const entry of plugins) {
    const plugin = asPlainRecord(entry)
    if (typeof plugin?.name === 'string') {
      dirs.set(plugin.name, dirs.has(plugin.name) ? null : plugin.path)
    }
  }
  return dirs
}

/** Claude omits `headersHelper` from mcp_status, so the definition in the row's own scope decides.
 *  Never run the helper: it is a command from the user or the repository. */
export function createHeadersHelperCheck(
  launch: ClaudeMcpLaunch | undefined,
  pluginHelperServers: Set<string>
) {
  const reads = new Map<string, Promise<Record<string, unknown> | null>>()
  let pluginDirs: Map<string, unknown> | undefined
  const once = (key: string, read: () => Promise<Record<string, unknown> | null>) => {
    const pending = reads.get(key) ?? read()
    reads.set(key, pending)
    return pending
  }
  const userConfig = ({ cwd, env }: ClaudeMcpLaunch) =>
    once('userConfig', () => readClaudeUserMcpConfig(cwd, env))
  const serversIn = async (scope: string, from: ClaudeMcpLaunch) => {
    switch (scope) {
      case 'user':
        return asPlainRecord((await userConfig(from))?.mcpServers)
      case 'local':
        return asPlainRecord(
          (await claudeFolderMcpConfig(await userConfig(from), from.cwd))?.mcpServers
        )
      case 'project':
        return readClaudeProjectMcpServers(from.cwd)
      default:
        return asPlainRecord((await readClaudeManagedMcpConfig())?.mcpServers)
    }
  }
  return async (row: McpServerStatus): Promise<boolean> => {
    // Claude 2.1.248 labels plugins dynamic. The prefix can restrict probing, never grant policy access.
    const legacyPlugin = !row.source && row.scope === 'dynamic' && row.name.startsWith('plugin:')
    const scope = legacyPlugin ? 'plugin' : (row.source ?? row.scope ?? '')
    if (usesHelper(row.config)) {
      if (scope === 'plugin') {
        pluginHelperServers.add(row.name)
      }
      return true
    }
    if (legacyPlugin && launch?.mcpServers?.[row.name]) {
      return true
    }
    switch (scope) {
      case 'dynamic':
        return usesHelper(launch?.mcpServers?.[row.name])
      case 'plugin': {
        if (pluginHelperServers.has(row.name)) {
          return true
        }
        const [, plugin, name] = row.name.split(':')
        const reported = asPlainRecord(row)?.pluginDir
        const dir = reported ?? (pluginDirs ??= pluginDirectories(launch?.plugins)).get(plugin)
        if (typeof dir !== 'string' || !isAbsolute(dir) || !name) {
          return true
        }
        const servers = await once(`plugin:${dir}`, () => readClaudePluginMcpServers(dir))
        const definition = asPlainRecord(servers?.[name])
        if (usesHelper(definition)) {
          pluginHelperServers.add(row.name)
          return true
        }
        // The init snapshot can predate a plugin reload.
        if (!reported && definition?.url !== asPlainRecord(row.config)?.url) {
          return true
        }
        return typeof definition?.url !== 'string'
      }
      case 'user':
      case 'local':
      case 'project':
      case 'managed':
      case 'enterprise': {
        const definition = launch && (await once(scope, () => serversIn(scope, launch)))?.[row.name]
        // An unverified definition may need the helper, and repeated refusals can ban this host.
        // Managed settings may also define `managed` servers, where Claude refuses a helper.
        return definition ? usesHelper(definition) : scope !== 'managed'
      }
      default:
        return false
    }
  }
}
