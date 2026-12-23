import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'

export function getEditorKeybindingsSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.editorKeybindings.title', 'Editor keybindings'),
    description: t(
      'settings.editorKeybindings.description',
      'Use Vim motions and commands in editable files and diffs.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'settings.editorKeybindings.vimMode',
        'Vim mode',
        { aliases: ['modal', 'keybindings'] },
        t
      ),
      ...translateSearchKeyword(
        'settings.editorKeybindings.clipboard.title',
        'Vim clipboard',
        { aliases: ['yank', 'register', 'unnamed', 'unnamedplus'] },
        t
      )
    ]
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
  const vimEnabled = settings.editorKeybindings === 'vim'
  const clipboardTitle = t('settings.editorKeybindings.clipboard.title', 'Vim clipboard')
  return (
    <SearchableSetting id={GENERAL_SETTING_ANCHORS.editorKeybindings} {...entry}>
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSegmentedControl
            ariaLabel={entry.title}
            value={vimEnabled ? 'vim' : 'default'}
            onChange={(editorKeybindings) => updateSettings({ editorKeybindings })}
            options={[
              { value: 'default', label: t('settings.editorKeybindings.default', 'Default') },
              { value: 'vim', label: t('settings.editorKeybindings.vim', 'Vim') }
            ]}
          />
        }
      />
      {vimEnabled ? (
        <SettingsGroupNestedRows>
          <SettingsRow
            label={clipboardTitle}
            description={t(
              'settings.editorKeybindings.clipboard.description',
              'Also copy to the system clipboard. "+ and "* always do.'
            )}
            control={
              <SettingsSegmentedControl
                ariaLabel={clipboardTitle}
                value={settings.vimClipboard ?? 'yank'}
                onChange={(vimClipboard) => updateSettings({ vimClipboard })}
                options={[
                  { value: 'off', label: t('settings.editorKeybindings.clipboard.off', 'Off') },
                  { value: 'yank', label: t('settings.editorKeybindings.clipboard.yank', 'Yank') },
                  {
                    value: 'yank-and-delete',
                    label: t(
                      'settings.editorKeybindings.clipboard.yankAndDelete',
                      'Yank and delete'
                    )
                  }
                ]}
              />
            }
          />
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
