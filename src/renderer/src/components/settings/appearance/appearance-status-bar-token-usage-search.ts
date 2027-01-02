import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export function getTokenUsageStatusBarToggles(): StatusBarToggleEntry[] {
  return [
    {
      id: 'claude',
      title: translate('auto.components.settings.appearance.search.931c53cd16', 'Claude usage'),
      description: translate(
        'auto.components.settings.appearance.search.de50c6f516',
        'Show Claude token and cost usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.c9fe3a7876', 'claude'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.afbb6a3767', 'tokens'],
        ['auto.components.settings.appearance.search.edbf0f63a0', 'cost'],
        ['auto.components.settings.appearance.search.dea0a9a665', 'anthropic']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.claudeToggleDescription',
        'Tokens and cost for the active workspace.'
      )
    },
    {
      id: 'codex',
      title: translate('auto.components.settings.appearance.search.40c10c4deb', 'Codex usage'),
      description: translate(
        'auto.components.settings.appearance.search.e9e4412545',
        'Show Codex token and cost usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.8dfd676c28', 'codex'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.afbb6a3767', 'tokens'],
        ['auto.components.settings.appearance.search.edbf0f63a0', 'cost'],
        ['auto.components.settings.appearance.search.97957e374e', 'openai']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.codexToggleDescription',
        'Tokens and cost for the active workspace.'
      )
    },
    {
      id: 'gemini',
      title: translate('auto.components.settings.appearance.search.585be839e9', 'Gemini usage'),
      description: translate(
        'auto.components.settings.appearance.search.9660c5b2f1',
        'Show Gemini token and cost usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.2804a920ad', 'gemini'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.afbb6a3767', 'tokens'],
        ['auto.components.settings.appearance.search.edbf0f63a0', 'cost'],
        ['auto.components.settings.appearance.search.51b0ccd6a2', 'google']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.geminiToggleDescription',
        'Tokens and cost for the active workspace.'
      )
    },
    {
      id: 'opencode-go',
      title: translate(
        'auto.components.settings.appearance.search.20e7d30150',
        'OpenCode Go usage'
      ),
      description: translate(
        'auto.components.settings.appearance.search.7f72de7cbe',
        'Show OpenCode Go token and cost usage in the status bar.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
        ['auto.components.settings.appearance.search.a9d56852eb', 'opencode'],
        ['auto.components.settings.appearance.search.d77537b580', 'opencode-go'],
        ['auto.components.settings.appearance.search.00a028f25f', 'usage'],
        ['auto.components.settings.appearance.search.afbb6a3767', 'tokens'],
        ['auto.components.settings.appearance.search.edbf0f63a0', 'cost']
      ]),
      toggleDescription: translate(
        'settings.appearance.statusBar.opencodeGoToggleDescription',
        'Tokens and cost for the active workspace.'
      )
    }
  ]
}
