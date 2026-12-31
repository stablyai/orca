import { useShowClaudeSettings } from '../../agents/use-show-claude-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getClaudeCodeThemeSyncSearchEntry } from './terminal-theme-search'

export function ClaudeCodeThemeSyncSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  if (!useShowClaudeSettings(settings)) {
    return null
  }
  const [entry] = getClaudeCodeThemeSyncSearchEntry()
  return (
    <SearchableSetting {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={settings.claudeCodeThemeSync}
        onChange={() => updateSettings({ claudeCodeThemeSync: !settings.claudeCodeThemeSync })}
      />
    </SearchableSetting>
  )
}
