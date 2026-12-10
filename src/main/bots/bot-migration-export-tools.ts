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

export async function exportMigrationTools(
  homePath: string,
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[]
): Promise<BotMigrationTool[]> {
  const servers = (await readRawBotToolsSnapshot(homePath).catch(() => ({ servers: [] }))).servers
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
      addSecretRequirement(secretsRequired, {
        scope: 'mcp-tool',
        target: server.name,
        names: headerNames,
        note: 'Re-enter HTTP header values or reconnect OAuth on target'
      })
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
      const safeArgs = server.args.map((arg) => {
        const { text, leftOut } = redactBotText(arg)
        redactedArgs += leftOut
        return text
      })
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
