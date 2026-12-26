import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { getChatBehaviorEntriesByKey } from './chat-behavior-search'

export function ChatComposerEditingSettings({
  entries,
  settings,
  updateSettings,
  forceVisible
}: {
  entries: ReturnType<typeof getChatBehaviorEntriesByKey>
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const composerSpellcheckEnabled = settings.nativeChatComposerSpellcheck !== false
  const composerVim = settings.nativeChatComposerKeybindings === 'vim'
  return (
    <>
      <SearchableSetting
        {...entries.composerSpellcheck}
        id={entries.composerSpellcheck.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.composerSpellcheck.title}
          description={entries.composerSpellcheck.description}
          checked={composerSpellcheckEnabled}
          ariaLabel={entries.composerSpellcheck.title}
          onChange={() =>
            updateSettings({ nativeChatComposerSpellcheck: !composerSpellcheckEnabled })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.composerVim}
        id={entries.composerVim.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.composerVim.title}
          description={entries.composerVim.description}
          checked={composerVim}
          ariaLabel={entries.composerVim.title}
          onChange={() =>
            updateSettings({ nativeChatComposerKeybindings: composerVim ? 'default' : 'vim' })
          }
        />
      </SearchableSetting>
    </>
  )
}
