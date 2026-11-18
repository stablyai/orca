import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import { FileExplorerSortModeSetting } from './FileExplorerSortModeSetting'
import { getFollowSymlinkedDirectoriesEntry, getLayoutEntries } from './appearance-search'

export function AppearanceFileExplorerSettings({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const layoutEntries = getLayoutEntries(t)
  const followSymlinkEntry = getFollowSymlinkedDirectoriesEntry(t)

  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.AppearancePane.8e374ce9a3', 'File explorer')}
    >
      <SearchableSetting
        title={
          layoutEntries[0]?.title ??
          t('auto.components.settings.AppearancePane.7e958ee950', 'Show Git-ignored files')
        }
        description={layoutEntries[0]?.description}
        keywords={layoutEntries[0]?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.AppearancePane.7e958ee950', 'Show Git-ignored files')}
          description={t(
            'auto.components.settings.AppearancePane.gitIgnoredGlossary',
            'Files matched by .gitignore.'
          )}
          checked={settings.showGitIgnoredFiles ?? true}
          onChange={() =>
            updateSettings({
              showGitIgnoredFiles: !(settings.showGitIgnoredFiles ?? true)
            })
          }
        />
      </SearchableSetting>
      <SearchableSetting {...followSymlinkEntry}>
        <SettingsSwitchRow
          label={followSymlinkEntry.title}
          description={followSymlinkEntry.description}
          checked={settings.followSymlinkedDirectories ?? false}
          onChange={() =>
            updateSettings({
              followSymlinkedDirectories: !settings.followSymlinkedDirectories
            })
          }
        />
      </SearchableSetting>
      <FileExplorerSortModeSetting settings={settings} updateSettings={updateSettings} />
    </SettingsGroupSubsection>
  )
}
