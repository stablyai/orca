import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentCliUpdateCheckTitle(t: Translate = translate): string {
  return t('settings.agents.cliUpdateCheck.title', 'Check for agent CLI updates')
}

export function getAgentCliUpdateCheckDescription(t: Translate = translate): string {
  return t(
    'settings.agents.cliUpdateCheck.description',
    'Periodically check whether installed coding agent CLIs have newer releases available.'
  )
}

export function getAgentCliUpdateCheckSearchKeywords(): string[] {
  return searchKeywords([
    { key: 'settings.agents.cliUpdateCheck.keywordCli', fallback: 'cli' },
    { key: 'settings.agents.cliUpdateCheck.keywordUpdate', fallback: 'update' },
    { key: 'settings.agents.cliUpdateCheck.keywordUpdates', fallback: 'updates' },
    { key: 'settings.agents.cliUpdateCheck.keywordCheck', fallback: 'check' },
    { key: 'settings.agents.cliUpdateCheck.keywordVersion', fallback: 'version' }
  ])
}
