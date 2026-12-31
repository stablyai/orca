import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getCodexGlobalInstructionsOverrideTitle(t: Translate = translate): string {
  return t(
    'settings.agents.codexGlobalInstructionsOverride.title',
    'Require current Codex AGENTS.override.md'
  )
}

export function getCodexGlobalInstructionsOverrideDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexGlobalInstructionsOverride.description',
    'Verify managed Codex homes match your global AGENTS.override.md before launch. Stops launches on missing, stale, or conflicting files without overwriting account files.'
  )
}

export function getCodexGlobalInstructionsOverrideSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['auto.components.settings.agents.search.5ded38b843', 'codex', { englishOnly: true }],
      [
        'settings.agents.codexGlobalInstructionsOverride.searchAgentsOverride',
        'AGENTS.override.md',
        { englishOnly: true }
      ],
      ['auto.components.settings.agents.search.be59907510', 'override'],
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      [
        'settings.agents.codexGlobalInstructionsOverride.searchGlobalInstructions',
        'global instructions'
      ],
      ['settings.agents.codexGlobalInstructionsOverride.searchStale', 'stale']
    ],
    t
  )
}
