import { useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  MAX_VIM_INSERT_ESCAPE_LENGTH,
  normalizeVimInsertEscape
} from '../../editor/monaco/vim-insert-escape'
import { Input } from '../../ui/input'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { translateSearchKeyword } from '../search/settings-search-keywords'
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
        'settings.editorKeybindings.insertEscape.keyword',
        'escape',
        { aliases: ['jj', 'jk', 'imap'] },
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
  const savedEscape = normalizeVimInsertEscape(settings.vimInsertEscape) ?? ''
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
        <SettingsRow
          label={t('settings.editorKeybindings.insertEscape.title', 'Insert mode escape')}
          description={t(
            'settings.editorKeybindings.insertEscape.description',
            'Keys typed quickly in insert mode that act as Esc, such as jj or jk. Leave blank to turn off.'
          )}
          control={
            // Remount on external changes so the draft never shows a stale value.
            <VimInsertEscapeInput
              key={savedEscape}
              saved={savedEscape}
              ariaLabel={t('settings.editorKeybindings.insertEscape.title', 'Insert mode escape')}
              onCommit={(vimInsertEscape) => updateSettings({ vimInsertEscape })}
            />
          }
        />
      ) : null}
    </SearchableSetting>
  )
}

function VimInsertEscapeInput({
  saved,
  ariaLabel,
  onCommit
}: {
  saved: string
  ariaLabel: string
  onCommit: (value: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(saved)
  const commit = (): void => {
    const next = normalizeVimInsertEscape(draft)
    if (next === null || next === saved) {
      setDraft(saved)
      return
    }
    onCommit(next)
  }
  return (
    <Input
      aria-label={ariaLabel}
      value={draft}
      maxLength={MAX_VIM_INSERT_ESCAPE_LENGTH}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit()
        }
      }}
      variant="code"
      className="w-20"
    />
  )
}
