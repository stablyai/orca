import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'

/** The Agents pane section holding the shared fallback-agent lists. */
export const AGENT_FALLBACK_AGENTS_SECTION_ID = 'agents-fallback-agents'

export function getFallbackAgentsTitle(t: Translate = translate): string {
  return t('settings.fallbackAgents.title', 'Fallback agents')
}

export function getFallbackAgentsDescription(t: Translate = translate): string {
  return t(
    'settings.fallbackAgents.listsDescription',
    'Where bot chats and workers continue when their agent hits a usage limit or stops responding. Each has its own order; empty turns it off.'
  )
}

export function getChatFallbackAgentsTitle(t: Translate = translate): string {
  return t('settings.fallbackAgents.chatTitle', 'Bot chats')
}

export function getChatFallbackAgentsDescription(t: Translate = translate): string {
  return t(
    'settings.fallbackAgents.chatDescription',
    'Used by bot chats when their agent hits a usage limit or stops responding, in this order. The same chat continues on the next agent. Up to five agents, each on its default or a picked model. A bot can use its own list instead in its settings.'
  )
}

export function getWorkerFallbackAgentsTitle(t: Translate = translate): string {
  return t('settings.fallbackAgents.workerTitle', 'Workers')
}

export function getWorkerFallbackAgentsDescription(t: Translate = translate): string {
  return t(
    'settings.fallbackAgents.workerDescription',
    'Used by workers when their agent hits a usage limit or stops responding, in this order. Up to five agents, each on its default or a picked model. A worker started with --fallback-agent uses that instead.'
  )
}

export function getFallbackAgentsSearchEntry(): SettingsSearchEntry {
  return {
    targetSectionId: AGENT_FALLBACK_AGENTS_SECTION_ID,
    title: getFallbackAgentsTitle(),
    description: getFallbackAgentsDescription(),
    keywords: searchKeywords([
      ['settings.fallbackAgents.searchLimit', 'usage limit'],
      ['settings.fallbackAgents.searchBackup', 'backup agent'],
      ['settings.fallbackAgents.searchQuota', 'quota'],
      ['settings.fallbackAgents.searchWorkers', 'workers'],
      ['settings.fallbackAgents.searchBots', 'bots'],
      ['settings.fallbackAgents.searchChats', 'bot chats']
    ])
  }
}
