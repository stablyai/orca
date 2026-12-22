import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentCliUpdateCheckTitle(t: Translate = translate): string {
  return t('settings.agents.cliUpdateCheck.title', 'Agent CLI updates')
}

export function getAgentCliUpdateCheckDescription(t: Translate = translate): string {
  return t(
    'settings.agents.cliUpdateCheck.description',
    'Auto-update native Claude Code installs on macOS and Linux; update other CLIs manually'
  )
}

export function getAgentCliUpdateCheckSearchKeywords(): string[] {
  return searchKeywords([
    { key: 'agentCliUpdate.allMachines', fallback: 'All connected machines' },
    {
      key: 'settings.agents.cliUpdateCheck.keywordCheckForUpdates',
      fallback: 'Check for agent CLI updates'
    },
    { key: 'agentCliUpdate.remind', fallback: 'Update reminder' },
    { key: 'agentCliUpdate.auto', fallback: 'Auto-update' },
    { key: 'settings.agents.cliUpdateCheck.keywordCli', fallback: 'cli' },
    { key: 'settings.agents.cliUpdateCheck.keywordUpdate', fallback: 'update' },
    { key: 'settings.agents.cliUpdateCheck.keywordUpdates', fallback: 'updates' },
    { key: 'settings.agents.cliUpdateCheck.keywordCheck', fallback: 'check' },
    { key: 'settings.agents.cliUpdateCheck.keywordVersion', fallback: 'version' }
  ])
}
