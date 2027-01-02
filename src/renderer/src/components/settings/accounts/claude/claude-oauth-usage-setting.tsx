import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingInfoButton } from '../setting-info-button'
import { getAccountsClaudeSearchEntries } from '../accounts-claude-search'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

type ClaudeOAuthUsageSettingProps = Pick<
  AccountsPaneSectionModel,
  'settings' | 'updateSettings' | 'recordFeatureInteraction'
>

export function ClaudeOAuthUsageSetting({
  settings,
  updateSettings,
  recordFeatureInteraction
}: ClaudeOAuthUsageSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('accounts.claude.oauthUsage.title', 'Check Claude usage')
  const description = t(
    'accounts.claude.oauthUsage.description',
    'Use your Claude Code login to check usage, credits and inactive accounts. Turn off for terminal readings only.'
  )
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
        checked={settings.claudeOAuthUsageEnabled !== false}
        onCheckedChange={(checked) => {
          recordFeatureInteraction('usage-tracking')
          updateSettings({ claudeOAuthUsageEnabled: checked })
        }}
      />
    </SearchableSetting>
  )
}
