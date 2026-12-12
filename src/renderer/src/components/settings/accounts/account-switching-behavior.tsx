import { useTranslate } from '@/i18n/use-translate'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsAntigravitySearchEntries } from './accounts-search'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import {
  AutomaticAccountSwitchingSetting,
  type useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { ClaudeOAuthUsageSetting } from './claude/claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from './running-session-switch-setting'
import {
  claudeAccountSwitchCopy,
  antigravityAccountSwitchCopy
} from '@/lib/provider-accounts/account-switch-copy'

export function AccountSwitchingBehavior({
  model,
  automaticSwitching
}: {
  model: AccountsPaneSectionModel
  automaticSwitching: ReturnType<typeof useAutomaticAccountSwitching>
}) {
  const t = useTranslate()
  const {
    settings,
    updateSettings,
    accountRuntime,
    searchQuery,
    isRemoteAccountScope,
    recordFeatureInteraction
  } = model
  const claudeSectionShown = matchesSettingsSearch(searchQuery, getAccountsClaudeSearchEntries())
  const automaticSwitchLabel = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  return (
    <SettingsGroup
      title={t('accounts.directory.behavior', 'Switching behavior')}
      className="not-has-[[data-settings-row]]:hidden"
    >
      {!isRemoteAccountScope && claudeSectionShown && (
        <RunningSessionSwitchSetting
          copy={claudeAccountSwitchCopy(t)}
          value={settings.claudeAccountSwitchRunningSessions}
          onChange={(value) => updateSettings({ claudeAccountSwitchRunningSessions: value })}
        />
      )}
      {!isRemoteAccountScope &&
        accountRuntime.runtime === 'host' &&
        matchesSettingsSearch(searchQuery, getAccountsAntigravitySearchEntries()) && (
          <RunningSessionSwitchSetting
            copy={antigravityAccountSwitchCopy(t)}
            value={settings.antigravityAccountSwitchRunningSessions}
            onChange={(value) => updateSettings({ antigravityAccountSwitchRunningSessions: value })}
          />
        )}
      {automaticSwitching &&
        matchesSettingsSearch(searchQuery, { title: automaticSwitchLabel }) && (
          <AutomaticAccountSwitchingSetting
            label={automaticSwitchLabel}
            switching={automaticSwitching}
          />
        )}
      {!isRemoteAccountScope && claudeSectionShown && (
        <ClaudeOAuthUsageSetting
          settings={settings}
          updateSettings={updateSettings}
          recordFeatureInteraction={recordFeatureInteraction}
        />
      )}
    </SettingsGroup>
  )
}
