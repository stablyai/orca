import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  McpConfigInspection,
  McpServerSummary
} from '../../../../../../shared/mcp/configuration/mcp-config'

export function formatMcpConfigError(
  config: Pick<McpConfigInspection, 'error' | 'errorCode' | 'errorDetail'>,
  t: Translate = translate
): string | undefined {
  switch (config.errorCode) {
    case 'config-too-large':
      return t(
        'settings.mcp.errors.configTooLarge',
        'MCP config exceeds the inspection size limit.'
      )
    case 'invalid-json':
      return config.errorDetail || t('settings.mcp.invalidJson', 'Invalid JSON')
    case 'invalid-collection':
      return t(
        'settings.mcp.errors.invalidCollection',
        'mcpServers must be an object keyed by server name.'
      )
    case 'collection-too-large':
      return t(
        'settings.mcp.errors.collectionTooLarge',
        'MCP server collection exceeds the inspection limits.'
      )
    case undefined:
      break
  }
  return config.error
}

export function formatMcpServerIssue(
  server: Pick<McpServerSummary, 'issue' | 'issueCode'>,
  t: Translate = translate
): string | undefined {
  switch (server.issueCode) {
    case 'entry-not-object':
      return t('settings.mcp.errors.entryNotObject', 'Server entry must be an object.')
    case 'command-too-long':
      return t(
        'settings.mcp.errors.commandTooLong',
        'Command exceeds the MCP inspection field limit.'
      )
    case 'url-too-long':
      return t('settings.mcp.errors.urlTooLong', 'URL exceeds the MCP inspection field limit.')
    case 'env-too-large':
      return t(
        'settings.mcp.errors.envTooLarge',
        'Environment exceeds the MCP inspection field limits.'
      )
    case 'missing-command-or-url':
      return t('settings.mcp.errors.missingCommandOrUrl', 'Missing command or URL.')
    case 'missing-url':
      return t('settings.mcp.errors.missingUrl', 'Missing URL.')
    case 'missing-command':
      return t('settings.mcp.errors.missingCommand', 'Missing command.')
    case undefined:
      break
  }
  return server.issue
}
