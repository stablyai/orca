import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '../../../ui/switch'
import { UsagePollingRow } from '../usage/UsagePollingRow'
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
  const title = t('accounts.claude.oauthUsage.title', 'Claude usage polling')
  const description = t(
    'accounts.claude.oauthUsage.description',
    'Uses your Claude Code sign-in to check usage, credits, and inactive accounts. Turn off to use live terminal readings only.'
  )
  return (
    <UsagePollingRow
      id="claude-oauth-usage"
      title={title}
      description={description}
      aboutLabel={t('accounts.claude.oauthUsage.about', 'About Claude usage polling')}
      keywords={['claude', 'usage', 'oauth', 'credentials', 'rate limit', 'status bar']}
    >
      <Switch
        id="claude-oauth-usage"
        aria-describedby="claude-oauth-usage-description"
        checked={settings.claudeOAuthUsageEnabled !== false}
        onCheckedChange={(checked) => {
          recordFeatureInteraction('usage-tracking')
          updateSettings({ claudeOAuthUsageEnabled: checked })
        }}
      />
    </UsagePollingRow>
  )
}
