import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { FileLinkOpenAs } from '../../../../../shared/editor/file-links/file-link-placement-settings'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getFileLinkPlacementSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.editorFileLinkPlacement.title', 'Open file links as'),
    description: t(
      'settings.editorFileLinkPlacement.description',
      'Split opens a file link from a terminal or chat beside the pane you clicked. Tab opens it as a tab in that pane, unless a pane already shows the file.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'settings.editorFileLinkPlacement.keywordFileLink',
        'file link',
        { aliases: ['split', 'tab', 'pane', 'group'] },
        t
      )
    ]
  }
}

export function EditorFileLinkPlacementSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getFileLinkPlacementSearchEntry(t)
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.fileLinkPlacement}
      {...entry}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label>{entry.title}</Label>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <SettingsSegmentedControl<FileLinkOpenAs>
        ariaLabel={entry.title}
        value={settings.openFileLinksPlacement ?? 'split'}
        onChange={(openFileLinksPlacement) => updateSettings({ openFileLinksPlacement })}
        options={[
          { value: 'split', label: t('settings.editorFileLinkPlacement.split', 'Split') },
          { value: 'tab', label: t('settings.editorFileLinkPlacement.tab', 'Tab') }
        ]}
      />
    </SearchableSetting>
  )
}
