import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getAiMemoryPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const keyword = searchKeywordTranslator(t)
  return [
    {
      targetSectionId: 'ai-memory-provider',
      title: t('settings.aiMemory.providerTitle', 'Memory provider'),
      description: t(
        'settings.aiMemory.providerDesc',
        'Pluggable memory backend. Additional providers can be registered alongside AI Memory (Akita).'
      ),
      keywords: [
        ...keyword('settings.aiMemory.search.aiMemory', 'ai memory'),
        ...keyword('settings.aiMemory.search.wiki', 'wiki'),
        ...keyword('settings.aiMemory.search.knowledge', 'knowledge'),
        ...keyword('settings.aiMemory.search.provider', 'provider')
      ]
    },
    {
      targetSectionId: 'ai-memory-connection',
      title: t('settings.aiMemory.connectionTitle', 'Server & binary'),
      description: t(
        'settings.aiMemory.connectionDesc',
        'Connection details for the active provider. Auto-detected from your local installation when available.'
      ),
      keywords: [
        ...keyword('settings.aiMemory.search.server', 'server'),
        ...keyword('settings.aiMemory.search.binary', 'binary'),
        ...keyword('settings.aiMemory.search.token', 'token')
      ]
    },
    {
      targetSectionId: 'ai-memory-project-links',
      title: t('settings.aiMemory.projectLinksTitle', 'Linked projects'),
      description: t(
        'settings.aiMemory.projectLinksDesc',
        'Map each Orca repository or folder workspace to its AI Memory project.'
      ),
      keywords: [
        ...keyword('settings.aiMemory.search.link', 'link'),
        ...keyword('settings.aiMemory.search.project', 'project'),
        ...keyword('settings.aiMemory.search.workspace', 'workspace')
      ]
    }
  ]
}
