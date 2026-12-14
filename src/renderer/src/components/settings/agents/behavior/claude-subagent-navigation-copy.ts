import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getClaudeSubagentNavigationTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.claudeSubagentNavigation.title',
    'Claude CLI subagent navigation'
  )
}

export function getClaudeSubagentNavigationDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.claudeSubagentNavigation.description',
    'Click a Claude CLI subagent in the sidebar to open it in its terminal. Uses a small Orca plugin in Claude CLI terminals only. Turn off to stop loading it.'
  )
}

export function getClaudeSubagentNavigationHelpLabel(t: Translate = translate): string {
  return t('auto.components.settings.claudeSubagentNavigation.helpLabel', 'About the Claude plugin')
}

export function getClaudeSubagentNavigationHelpTooltip(t: Translate = translate): string {
  return t(
    'auto.components.settings.claudeSubagentNavigation.helpTooltip',
    'To open subagents from the sidebar, Orca loads a small local plugin in new Claude CLI terminals and adds a shortcut to Claude’s keybindings. Needs Claude 2.1.300+ and Agent status hooks; shortcuts you delete stay deleted.'
  )
}

export function getClaudeSubagentNavigationPolicyTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.claudeSubagentNavigation.policyTitle',
    'Skipped automatically.'
  )
}

export function getClaudeSubagentNavigationPolicyBody(t: Translate = translate): string {
  return t(
    'auto.components.settings.claudeSubagentNavigation.policyBody',
    'Your organization’s Claude policy blocks plugins, so Claude CLI starts normally without it.'
  )
}

export function getClaudeSubagentNavigationSearchKeywords(): string[] {
  return searchKeywords([
    {
      key: 'auto.components.settings.agents.search.f412abbba5',
      fallback: 'claude',
      englishOnly: true
    },
    {
      key: 'auto.components.settings.claudeSubagentNavigation.search.subagent',
      fallback: 'subagent'
    },
    {
      key: 'auto.components.settings.claudeSubagentNavigation.search.navigation',
      fallback: 'navigation'
    },
    { key: 'auto.components.settings.claudeSubagentNavigation.search.plugin', fallback: 'plugin' },
    { key: 'auto.components.settings.claudeSubagentNavigation.search.mod', fallback: 'mod' },
    {
      key: 'auto.components.settings.claudeSubagentNavigation.search.shortcut',
      fallback: 'shortcut'
    }
  ])
}
