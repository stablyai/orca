// MCP tool export helper for Orca-to-Orca bot migration (strictly secret-free).
import {
  sanitizeMigrationToolUrl,
  type BotMigrationSecretRequirement,
  type BotMigrationTool,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText } from '../../shared/bots/bot-text-scan'
import { addSecretRequirement } from './bot-migration-export-files'
import { botToolCredentialHeaderNames } from './bot-tool-credentials'
import { readRawBotToolsSnapshot } from './bot-tools-snapshot'

const SECRET_ARG_FLAG =
  /^(?:--?(?:api[-_]?key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|pwd|bearer|credential|key)|-k)$/i

export async function exportMigrationTools(
  homePath: string,
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[]
): Promise<BotMigrationTool[]> {
  let servers: Awaited<ReturnType<typeof readRawBotToolsSnapshot>>['servers'] = []
  try {
    servers = (await readRawBotToolsSnapshot(homePath)).servers
  } catch (error) {
    warnings.push({
      kind: 'tool',
      name: 'mcp-tools',
      reason: `could not read MCP tool configuration: ${error instanceof Error ? error.message : String(error)}`
    })
    return []
  }
  const tools: BotMigrationTool[] = []
  for (const server of servers) {
    if ('url' in server) {
      const { url, strippedCredentialsOrQuery } = sanitizeMigrationToolUrl(server.url)
      const headerNames = [
        ...new Set(
          server.credential
            ? botToolCredentialHeaderNames(homePath, server.credential)
            : Object.keys(server.headers ?? {})
        )
      ].sort()
      if (strippedCredentialsOrQuery) {
        warnings.push({
          kind: 'tool',
          name: server.name,
          reason: 'stripped URL credentials or query parameters from MCP server URL'
        })
      }
      if (headerNames.length > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'mcp-tool',
          target: server.name,
          names: headerNames,
          note: 'Re-enter HTTP header values or reconnect OAuth on target'
        })
      } else if (server.credential) {
        addSecretRequirement(secretsRequired, {
          scope: 'mcp-tool',
          target: server.name,
          names: ['OAuth connection'],
          note: 'Reconnect OAuth for this MCP server on target'
        })
      }
      tools.push({
        kind: 'http',
        name: server.name,
        url,
        ...(server.transport ? { transport: server.transport } : {}),
        requiredHeaders: headerNames
      })
    } else {
      const requiredEnv = Object.keys(server.env ?? {}).sort()
      addSecretRequirement(secretsRequired, {
        scope: 'mcp-tool',
        target: server.name,
        names: requiredEnv,
        note: 'Re-enter MCP server environment variables on target'
      })
      let redactedArgs = 0
      const safeArgs: string[] = []
      let redactNext = false
      for (const arg of server.args) {
        if (redactNext && !arg.startsWith('-')) {
          safeArgs.push('[REDACTED]')
          redactedArgs += 1
          redactNext = false
          continue
        }
        redactNext = SECRET_ARG_FLAG.test(arg)
        const { text, leftOut } = redactBotText(arg)
        redactedArgs += leftOut
        safeArgs.push(text)
      }
      if (redactedArgs > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'mcp-tool',
          target: server.name,
          names: [`${redactedArgs} redacted CLI argument${redactedArgs === 1 ? '' : 's'}`],
          note: 'Secret-looking CLI arguments were redacted from MCP tool command args'
        })
      }
      tools.push({
        kind: 'command',
        name: server.name,
        command: server.command,
        args: safeArgs,
        requiredEnv
      })
    }
  }
  return tools
}
