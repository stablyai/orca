import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentSessionNameSyncTitle(t: Translate = translate): string {
  return t('settings.agents.sessionNameSync.title', 'Rename agent sessions with their tab')
}

export function getAgentSessionNameSyncDescription(t: Translate = translate): string {
  return t(
    'settings.agents.sessionNameSync.description',
    'When you rename a tab, Orca also renames the session of the agent running in it, by sending the agent’s own rename command once the agent is idle and its input is empty.'
  )
}

export function getAgentSessionNameSyncSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      { key: 'auto.components.settings.agents.search.96ba2373b6', fallback: 'agent' },
      { key: 'auto.components.settings.agents.search.5784ae8c43', fallback: 'rename' },
      { key: 'auto.components.settings.agents.search.a79d266f71', fallback: 'session' },
      { key: 'auto.components.settings.agents.search.be7ea3553b', fallback: 'tab' },
      { key: 'auto.components.settings.agents.search.6956646a1e', fallback: 'title' },
      { key: 'auto.components.settings.agents.search.966890236d', fallback: 'name' },
      { key: 'settings.agents.sessionNameSync.keywordSync', fallback: 'sync' },
      { key: 'settings.agents.sessionNameSync.keywordResume', fallback: 'resume' }
    ],
    t
  )
}

export function getAgentSessionNameSyncSearchEntry() {
  return {
    title: getAgentSessionNameSyncTitle(),
    description: getAgentSessionNameSyncDescription(),
    keywords: getAgentSessionNameSyncSearchKeywords()
  }
}
