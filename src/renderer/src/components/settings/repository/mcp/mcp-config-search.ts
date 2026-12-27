import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getRepositoryMcpConfigSearchEntries(
  repo: Repo,
  t: Translate = translate
): SettingsSearchEntry[] {
  return [
    {
      title: t('auto.components.settings.repository.search.b1b5a4139d', 'MCP configs'),
      description: t(
        'auto.components.settings.repository.search.3c31801626',
        'Inspect project-level MCP server config files.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.343f0a508c', 'mcp'],
          ['auto.components.settings.repository.search.16dc7a4637', 'model context protocol'],
          ['auto.components.settings.repository.search.e760e3fae7', '.mcp.json'],
          ['auto.components.settings.repository.search.26f42fe773', '.cursor/mcp.json'],
          ['auto.components.settings.repository.search.db11b337c4', '.claude.json'],
          ['auto.components.settings.repository.search.d73fb47b45', '.claude/mcp.json']
        ],
        t
      )
    }
  ]
}
