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
}

const usesHelper = (definition: unknown) => 'headersHelper' in (asPlainRecord(definition) ?? {})

/** Claude omits `headersHelper` from mcp_status, so the definition in the row's own scope decides.
 *  Never run the helper: it is a command from the user or the repository. */
export function createHeadersHelperCheck(launch: ClaudeMcpLaunch | undefined) {
  const reads = new Map<string, Promise<Record<string, unknown> | null>>()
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
    if (usesHelper(row.config)) {
      return true
    }
    const scope = row.source ?? row.scope ?? ''
    switch (scope) {
      case 'dynamic':
        return usesHelper(launch?.mcpServers?.[row.name])
      case 'plugin': {
        // Claude reports pluginDir on the status row, outside the SDK's typed config.
        const dir = asPlainRecord(row)?.pluginDir
        const name = row.name.split(':')[2]
        if (typeof dir !== 'string' || !isAbsolute(dir) || !name) {
          return true
        }
        const servers = await once(`plugin:${dir}`, () => readClaudePluginMcpServers(dir))
        const definition = asPlainRecord(servers?.[name])
        return typeof definition?.url !== 'string' || usesHelper(definition)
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
