import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { searchKeywords } from '../search/settings-search-keywords'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'

export function getEditorKeybindingsSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.editorKeybindings.title', 'Editor keybindings'),
    description: t(
      'settings.editorKeybindings.description',
      'Use Vim motions and commands in editable files and diffs.'
    ),
    keywords: searchKeywords(
      [
        ['settings.editorKeybindings.vimMode', 'Vim mode', { aliases: ['modal', 'keybindings'] }],
        [
          'settings.editorKeybindings.relativeLineNumbers',
          'Relative line numbers',
          { aliases: ['relativenumber', 'rnu'] }
        ]
      ],
      t
    )
  }
}

export function EditorKeybindingsSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getEditorKeybindingsSearchEntry(t)
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.editorKeybindings} {...entry}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSegmentedControl
            ariaLabel={entry.title}
            value={settings.editorKeybindings === 'vim' ? 'vim' : 'default'}
            onChange={(editorKeybindings) => updateSettings({ editorKeybindings })}
            options={[
              { value: 'default', label: t('settings.editorKeybindings.default', 'Default') },
              { value: 'vim', label: t('settings.editorKeybindings.vim', 'Vim') }
            ]}
          />
        }
      />
      {settings.editorKeybindings === 'vim' ? (
        <SettingsGroupNestedRows>
          <SettingsSwitchRow
            label={t('settings.editorKeybindings.relativeLineNumbers', 'Relative line numbers')}
            description={t(
              'settings.editorKeybindings.relativeLineNumbersDescription',
              'Number lines by their distance from the cursor.'
            )}
            checked={settings.editorVimRelativeLineNumbers}
            onChange={(editorVimRelativeLineNumbers) =>
              updateSettings({ editorVimRelativeLineNumbers })
            }
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
