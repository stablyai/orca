import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getTerminalSetupScriptSearchEntries } from './appearance/terminal-window-search'
import { useTranslate } from '@/i18n/use-translate'

type TerminalSetupScriptSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalSetupScriptSection({
  settings,
  updateSettings
}: TerminalSetupScriptSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [entry] = getTerminalSetupScriptSearchEntries()
  return (
    <SettingsGroup
      title={t('components.settings.TerminalSetupScript.title', 'Workspace setup script')}
      description={t(
        'components.settings.TerminalSetupScript.description',
        'The repository setup script runs in a background "Setup" tab when a new workspace is created.'
      )}
    >
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
      >
        <SettingsSwitchRow
          label={entry.title}
          description={entry.description}
          checked={settings.closeSetupTabOnSuccess === true}
          onChange={() =>
            updateSettings({ closeSetupTabOnSuccess: !settings.closeSetupTabOnSuccess })
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
