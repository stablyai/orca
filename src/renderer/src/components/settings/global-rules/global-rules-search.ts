import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getGlobalRulesPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const keyword = searchKeywordTranslator(t)
  return [
    {
      title: t('settings.globalRules.title', 'Global rules'),
      description: t(
        'settings.globalRules.description',
        'One ~/.agents/AGENTS.md rules file synced to your installed coding agents.'
      ),
      keywords: [
        ...keyword('settings.globalRules.search.rules', 'rules'),
        ...keyword('settings.globalRules.search.instructions', 'instructions'),
        ...keyword('settings.globalRules.search.agentsMd', 'AGENTS.md'),
        ...keyword('settings.globalRules.search.claudeMd', 'CLAUDE.md'),
        ...keyword('settings.globalRules.search.geminiMd', 'GEMINI.md'),
        ...keyword('settings.globalRules.search.symlink', 'symlink')
      ]
    }
  ]
}
