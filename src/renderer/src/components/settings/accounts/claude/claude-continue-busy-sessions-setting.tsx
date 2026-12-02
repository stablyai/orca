import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

export function ClaudeContinueBusySessionsSetting({
  settings,
  updateSettings
}: Pick<AccountsPaneSectionModel, 'settings' | 'updateSettings'>): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'accounts.claude.switchSessions.continueBusyTitle',
    'Ask busy sessions to carry on after a restart'
  )
  const description = t(
    'accounts.claude.switchSessions.continueBusyDescription',
    'When an account switch restarts a terminal where Claude was working, Orca asks it to check its last step and carry on.'
  )
  const enabled = settings.claudeAccountSwitchContinueBusySessions === true
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={['claude', 'account', 'switch', 'restart', 'continue', 'busy']}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ claudeAccountSwitchContinueBusySessions: !enabled })}
      />
    </SearchableSetting>
  )
}
