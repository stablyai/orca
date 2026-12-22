import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

/** The Agents pane section holding the shared fallback-agent list. */
export const AGENT_FALLBACK_AGENTS_SECTION_ID = 'agents-fallback-agents'

export function getFallbackAgentsTitle(t: Translate = translate): string {
  return t('settings.fallbackAgents.title', 'Fallback agents')
}

export function getFallbackAgentsDescription(t: Translate = translate): string {
  return t(
    'settings.fallbackAgents.sharedDescription',
    'Used by bot chats and workers when their agent hits a usage limit, in this order. The same chat continues on the next agent; empty turns it off.'
  )
}

export function getFallbackAgentsOrderTitle(t: Translate = translate): string {
  return t('settings.fallbackAgents.orderTitle', 'Fallback order')
}

export function getFallbackAgentsOrderDescription(t: Translate = translate): string {
  return t(
    'settings.fallbackAgents.orderDescription',
    'Up to five agents, each on its default or a picked model. The same agent may appear again on another model. A bot can use its own list instead in its settings.'
  )
}

export function getFallbackAgentsSearchEntry(): SettingsSearchEntry {
  return {
    targetSectionId: AGENT_FALLBACK_AGENTS_SECTION_ID,
    title: getFallbackAgentsTitle(),
    description: getFallbackAgentsDescription(),
    keywords: [
      ...translateSearchKeyword('settings.fallbackAgents.searchLimit', 'usage limit'),
      ...translateSearchKeyword('settings.fallbackAgents.searchBackup', 'backup agent'),
      ...translateSearchKeyword('settings.fallbackAgents.searchQuota', 'quota'),
      ...translateSearchKeyword('settings.fallbackAgents.searchWorkers', 'workers'),
      ...translateSearchKeyword('settings.fallbackAgents.searchBots', 'bots')
    ]
  }
}
