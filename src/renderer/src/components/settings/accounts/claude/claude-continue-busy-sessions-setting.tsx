import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywordTranslator } from '../../search/settings-search-keywords'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

export function getClaudeContinueBusySessionsSearchEntry(
  t: Translate = translate
): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t(
      'accounts.claude.switchSessions.continueBusyTitle',
      'Ask terminals cut off mid-reply to carry on after a restart'
    ),
    description: t(
      'accounts.claude.switchSessions.continueBusyDescription',
      'When an account switch restarts a terminal in this window while Claude is partway through a reply, Orca asks it to check its last step and carry on.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('accounts.claude.switchSessions.keyword.restart', 'restart'),
      ...translateSearchKeyword('accounts.claude.switchSessions.keyword.continue', 'continue'),
      ...translateSearchKeyword('accounts.claude.switchSessions.keyword.busy', 'busy')
    ]
  }
}

export function ClaudeContinueBusySessionsSetting({
  settings,
  updateSettings
}: Pick<AccountsPaneSectionModel, 'settings' | 'updateSettings'>): React.JSX.Element {
  const entry = getClaudeContinueBusySessionsSearchEntry(useTranslate())
  const enabled = settings.claudeAccountSwitchContinueBusySessions === true
  return (
    <SearchableSetting {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={enabled}
        onChange={() => updateSettings({ claudeAccountSwitchContinueBusySessions: !enabled })}
      />
    </SearchableSetting>
  )
}
