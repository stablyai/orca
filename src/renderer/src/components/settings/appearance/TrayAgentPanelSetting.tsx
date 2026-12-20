import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { getTrayAgentPanelEntries } from './appearance-system-presence-search'

/** Windows only: the agents panel from the tray icon. */
export function TrayAgentPanelSetting({
  enabled,
  updateSettings
}: {
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getTrayAgentPanelEntries({ showTrayAgentPanel: true })[0]
  const title = t('settings.appearance.trayAgentPanel.title', 'Show agents from tray icon')
  return (
    <SearchableSetting title={title} description={entry?.description} keywords={entry?.keywords}>
      <SettingsSwitchRow
        label={title}
        description={t(
          'settings.appearance.trayAgentPanel.description',
          'Click the tray icon to see running agents by project and worktree. Double-click to open Orca. Right-click for the menu.'
        )}
        // Off by default: on Windows a click on the tray icon already brings Orca back.
        checked={enabled}
        onChange={() => updateSettings({ showTrayAgentPanel: !enabled })}
      />
    </SearchableSetting>
  )
}
