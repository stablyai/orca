import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getMcpServersButtonEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.mcpServers.showButton', 'Show MCP servers button'),
    description: t(
      'settings.mcpServers.showButtonDescription',
      'Show the MCP servers shortcut in the sidebar.'
    )
  }
}

export function getMcpServersPaneSearchEntries(
  t: Translate = translate,
  showDesktopOnlySettings = true
): SettingsSearchEntry[] {
  const entries: SettingsSearchEntry[] = [
    {
      title: t('settings.mcpServers.title', 'MCP servers'),
      description: t(
        'settings.mcpServers.description',
        'Servers your agents can use. Changes apply to new sessions.'
      ),
      keywords: searchKeywords(
        [
          ['settings.mcpServers.search.mcp', 'mcp'],
          ['settings.mcpServers.search.protocol', 'model context protocol'],
          ['settings.mcpServers.search.tools', 'tools'],
          ['settings.mcpServers.search.servers', 'servers']
        ],
        t
      )
    }
  ]
  if (showDesktopOnlySettings) {
    entries.push(getMcpServersButtonEntry(t))
  }
  return entries
}
