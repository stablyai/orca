import { useEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../ui/input'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { APPSHOT_SETTINGS_TARGET_ID, getAppshotSearchEntries } from './computer-use-search'
import {
  nativeChatAppshotSupported,
  normalizeNativeChatAppshotShortcut
} from '#shared/native-chat/appshot/native-chat-appshot'

/** macOS Appshot: opt-in global shortcut that attaches the front window to the last used chat. */
export function AppshotSettings({ disabled }: { disabled: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = useAppStoreKey('settings', (s) => s?.nativeChatAppshotEnabled === true)
  const saved = useAppStoreKey('settings', (s) =>
    normalizeNativeChatAppshotShortcut(s?.nativeChatAppshotShortcut)
  )
  const { updateSettings } = appStoreActions
  const [draft, setDraft] = useState(saved)
  useEffect(() => setDraft(saved), [saved])
  const commit = (): void => {
    const next = normalizeNativeChatAppshotShortcut(draft)
    setDraft(next)
    if (next !== saved) {
      void updateSettings({ nativeChatAppshotShortcut: next })
    }
  }
  const platform = window.api.platform?.get()
  if (!platform || !nativeChatAppshotSupported(platform.platform, platform.osRelease ?? '')) {
    return null
  }
  const [entry] = getAppshotSearchEntries()

  return (
    <SearchableSetting {...entry} id={APPSHOT_SETTINGS_TARGET_ID}>
      <SettingsGroup>
        <SettingsSwitchRow
          label={t('settings.computerUse.appshot.label', 'Appshot')}
          description={t(
            'settings.computerUse.appshot.description',
            'Press the shortcut in any app to pick its front window and attach it to your last used chat. Return attaches, Esc cancels. Uses the Accessibility and Screenshots access above.'
          )}
          checked={enabled}
          disabled={disabled && !enabled}
          onChange={() => void updateSettings({ nativeChatAppshotEnabled: !enabled })}
        />
        {enabled ? (
          <SettingsRow
            label={t('settings.computerUse.appshot.shortcut', 'Appshot shortcut')}
            description={t(
              'settings.computerUse.appshot.shortcutDescription',
              'Electron accelerator with at least one modifier, for example Control+Alt+Command+A.'
            )}
            control={
              <Input
                variant="code"
                className="h-8 w-56"
                value={draft}
                spellCheck={false}
                aria-label={t('settings.computerUse.appshot.shortcut', 'Appshot shortcut')}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    commit()
                  }
                }}
              />
            }
          />
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
