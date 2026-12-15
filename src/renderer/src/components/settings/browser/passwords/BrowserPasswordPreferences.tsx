import { useTranslate } from '@/i18n/use-translate'
import type { BrowserPasswordReauthMethod } from '../../../../../../shared/browser/passwords/browser-passwords-types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { getBrowserPasswordPreferencesSearchEntries } from './browser-password-preferences-search'

/** App-wide save and fill behaviour; the vault itself is per profile. */
export function BrowserPasswordPreferences({
  settings,
  updateSettings,
  reauthMethod
}: {
  settings: Pick<
    GlobalSettings,
    'browserPasswordsOfferToSave' | 'browserPasswordsFillRequiresReauth'
  >
  updateSettings: (updates: Partial<GlobalSettings>) => void
  reauthMethod: BrowserPasswordReauthMethod | null
}): React.JSX.Element {
  const t = useTranslate()
  const [offerToSaveEntry, fillReauthEntry] = getBrowserPasswordPreferencesSearchEntries(t)
  const offerToSave = settings.browserPasswordsOfferToSave !== false
  const fillRequiresReauth = settings.browserPasswordsFillRequiresReauth === true
  return (
    <div className="divide-y divide-border/50">
      <SettingsSwitchRow
        label={offerToSaveEntry.title}
        description={offerToSaveEntry.description}
        checked={offerToSave}
        onChange={() => updateSettings({ browserPasswordsOfferToSave: !offerToSave })}
      />
      <SettingsSwitchRow
        label={fillReauthEntry.title}
        description={
          reauthMethod === 'touch-id'
            ? fillReauthEntry.description
            : reauthMethod === 'touch-id-unavailable'
              ? t(
                  'settings.browser.passwords.reauthUnavailable',
                  'Touch ID can’t be used right now, so Orca won’t show, copy or fill a password that needs it.'
                )
              : t(
                  'settings.browser.passwords.noReauth',
                  'This computer can’t confirm it’s you with Touch ID, so passwords show and fill without a check.'
                )
        }
        checked={fillRequiresReauth && reauthMethod !== 'none'}
        disabled={reauthMethod !== 'touch-id'}
        onChange={() => updateSettings({ browserPasswordsFillRequiresReauth: !fillRequiresReauth })}
      />
    </div>
  )
}
