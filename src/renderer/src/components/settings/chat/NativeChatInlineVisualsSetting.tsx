import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  resolveNativeChatVisualDisplayMode,
  type NativeChatVisualDisplayMode
} from '../../../../../shared/native-chat/settings/native-chat-visual-display-mode'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getChatInlineVisualsSearchEntry } from './chat-inline-visuals-search'

type NativeChatInlineVisualsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}

export function NativeChatInlineVisualsSetting({
  settings,
  updateSettings,
  forceVisible = false
}: NativeChatInlineVisualsSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const mode = resolveNativeChatVisualDisplayMode(settings)
  const entry = getChatInlineVisualsSearchEntry()
  const query = useAppStoreKey('settingsSearchQuery')
  // Skip the whole group, not just its row, so a filtered-out row leaves no empty slot.
  if (!forceVisible && !matchesSettingsSearch(query, [entry])) {
    return null
  }
  const options: readonly { value: NativeChatVisualDisplayMode; label: string }[] = [
    {
      value: 'inline',
      label: t('components.settings.nativeChat.inlineVisualsMode.inline', 'Inline')
    },
    {
      value: 'browser-tab',
      label: t('components.settings.nativeChat.inlineVisualsMode.browserTab', 'Browser tab')
    },
    {
      value: 'system-browser',
      label: t('components.settings.nativeChat.inlineVisualsMode.systemBrowser', 'System browser')
    },
    {
      value: 'off',
      label: t('components.settings.nativeChat.inlineVisualsMode.off', 'Off')
    }
  ]

  return (
    <SettingsGroup>
      <SearchableSetting
        {...entry}
        id="chat-inline-visuals"
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsRow
          label={entry.title}
          description={entry.description}
          control={
            <SettingsSegmentedControl<NativeChatVisualDisplayMode>
              size="sm"
              ariaLabel={t(
                'components.settings.nativeChat.inlineVisualsDisplayModeLabel',
                'Inline visuals display mode'
              )}
              value={mode}
              onChange={(nextMode) => updateSettings({ nativeChatVisualDisplayMode: nextMode })}
              options={options}
            />
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
