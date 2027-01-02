import { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingInfoButton } from '../setting-info-button'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { getAccountsClaudeSearchEntries } from '../accounts-claude-search'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

export type ClaudeOAuthUsageFocusState = 'loading' | 'ready' | 'unavailable'

type ClaudeOAuthUsageSettingProps = Pick<
  AccountsPaneSectionModel,
  'settings' | 'updateSettings' | 'accountOwner' | 'recordFeatureInteraction'
> & {
  onFocusStateChange?: (state: ClaudeOAuthUsageFocusState) => void
}

export function ClaudeOAuthUsageSetting({
  settings,
  updateSettings,
  accountOwner,
  onFocusStateChange,
  recordFeatureInteraction
}: ClaudeOAuthUsageSettingProps): React.JSX.Element {
  const t = useTranslate()
  const host = useSettingsHostLabel(accountOwner)
  const { setting, readOnly, update } = useHostSetting({
    owner: accountOwner,
    settingKey: 'claudeOAuthUsageEnabled',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  const title = t('accounts.claude.oauthUsage.title', 'Check Claude usage')
  const description =
    setting.state === 'error'
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : setting.state === 'unsupported' || readOnly
        ? getHostSettingUnsupportedNote(host, t)
        : t(
            'accounts.claude.oauthUsage.description',
            'Use your Claude Code login to check usage, credits and inactive accounts. Turn off for terminal readings only.'
          )
  const disabled = setting.state !== 'ready' || readOnly
  const focusState: ClaudeOAuthUsageFocusState =
    setting.state === 'loading' ? 'loading' : disabled ? 'unavailable' : 'ready'
  useEffect(() => {
    onFocusStateChange?.(focusState)
  }, [focusState, onFocusStateChange])
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={description}
      keywords={getAccountsClaudeSearchEntries()[2]?.keywords}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Label htmlFor="claude-oauth-usage" className="min-w-0">
          <span className="truncate">{title}</span>
        </Label>
        <SettingInfoButton
          label={t('accounts.claude.oauthUsage.about', 'About Claude usage checks')}
          text={description}
        />
      </div>
      <span id="claude-oauth-usage-description" className="sr-only">
        {description}
      </span>
      <Switch
        id="claude-oauth-usage"
        aria-describedby="claude-oauth-usage-description"
        checked={setting.state === 'ready' ? setting.value : true}
        disabled={disabled}
        onCheckedChange={(checked) => {
          recordFeatureInteraction('usage-tracking')
          void update(checked)
        }}
      />
    </SearchableSetting>
  )
}
