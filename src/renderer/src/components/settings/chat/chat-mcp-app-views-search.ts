import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getChatMcpAppViewsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-mcp-app-views',
  title: translate('components.settings.nativeChat.mcpAppViewsTitle', 'MCP App views'),
  description: translate(
    'components.settings.nativeChat.mcpAppViewsCopy',
    'Show the interactive views that MCP tools return inside the chat. A view runs in a sandbox and uses its own MCP server through the chat’s agent.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.mcpAppViewsSearchMcpApps',
      'MCP Apps'
    ),
    ...translateSearchKeyword('components.settings.nativeChat.mcpAppViewsSearchUi', 'MCP UI')
  ]
}))
