import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

/** Off by default: a move to an account in another organization stops at Claude's own question. */
export function ClaudeAccountSwitchAcrossOrganizationsSetting({
  settings,
  updateSettings
}: Pick<AccountsPaneSectionModel, 'settings' | 'updateSettings'>): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'accounts.claude.acrossOrganizations.title',
    'Let moved chats continue on an account in another organization'
  )
  const description = t(
    'accounts.claude.acrossOrganizations.description',
    "Claude won't stop to ask which account to use. The chat's history is shared with the new account."
  )
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={description}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor="claude-account-switch-across-organizations">{title}</Label>
        <p
          id="claude-account-switch-across-organizations-description"
          className="text-xs text-muted-foreground"
        >
          {description}
        </p>
      </div>
      <Switch
        id="claude-account-switch-across-organizations"
        aria-describedby="claude-account-switch-across-organizations-description"
        checked={settings.claudeAccountSwitchAcrossOrganizations === true}
        onCheckedChange={(checked) =>
          updateSettings({ claudeAccountSwitchAcrossOrganizations: checked })
        }
      />
    </SearchableSetting>
  )
}
