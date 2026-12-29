import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getGitHubMergeQueueSearchEntry } from './github-merge-queue-search'

/** The sidebar reads queues from this window, so the switch is saved on this computer. */
export function GitHubMergeQueueSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getGitHubMergeQueueSearchEntry(t)
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="max-w-none"
    >
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        setting="showGitHubMergeQueue"
        checked={settings.showGitHubMergeQueue !== false}
        onChange={(checked) => void updateSettings({ showGitHubMergeQueue: checked })}
      />
    </SearchableSetting>
  )
}
