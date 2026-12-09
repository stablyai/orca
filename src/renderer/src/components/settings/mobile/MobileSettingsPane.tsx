import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { MobilePane } from './MobilePane'
import { RemoteMobilePairingPane } from './pairing/RemoteMobilePairingPane'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  getMobileOverviewSearchEntry,
  getMobileSidebarShortcutSearchEntry
} from './mobile-settings-search'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { MobileRelayBetaNotice } from '../../mobile/pairing/MobileRelayBetaNotice'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

const ORCA_IOS_APP_STORE_URL = 'https://apps.apple.com/app/orca-ide/id6766130217'
const ORCA_ANDROID_APK_URL = 'https://orca.dev/download/android'

export function MobileSettingsPane({
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: {
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const showMobileButton = useAppStore((s) => s.settings?.showMobileButton === true)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const settingsNavigationTarget = useAppStore((s) => s.settingsNavigationTarget)
  const clearSettingsTarget = useAppStore((s) => s.clearSettingsTarget)
  const autoGenerate =
    settingsNavigationTarget?.pane === 'mobile' &&
    settingsNavigationTarget.intent === 'generate-mobile-qr'
  const remoteEnvironmentId =
    hostScope.target.kind === 'environment' && !isPairedWebClientWindow()
      ? hostScope.target.environmentId
      : null

  return (
    <div className="space-y-8">
      <SettingsGroup>
        <SearchableSetting
          title={t('auto.components.settings.MobileSettingsPane.e7a3ae8c4e', 'Mobile')}
          description={t(
            'auto.components.settings.MobileSettingsPane.174f4a3c6d',
            'Control terminals and agents from your phone.'
          )}
          keywords={getMobileOverviewSearchEntry().keywords}
          className="py-3"
        >
          <div className="space-y-2 text-xs text-muted-foreground">
            <p>
              {t(
                'auto.components.settings.MobileSettingsPane.installIntro',
                'Install Orca Mobile from the'
              )}{' '}
              <button
                type="button"
                onClick={(event) => openAppHttpLink(ORCA_IOS_APP_STORE_URL, { event })}
                className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              >
                {t('auto.components.settings.MobileSettingsPane.b5a2ed83ff', 'App Store')}
              </button>
              {' · '}
              <button
                type="button"
                // Link the pinned release APK until Android distribution moves to Google Play.
                onClick={(event) => openAppHttpLink(ORCA_ANDROID_APK_URL, { event })}
                className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              >
                {t('auto.components.settings.MobileSettingsPane.androidApkLabel', 'Android APK')}
              </button>
              {t('auto.components.settings.MobileSettingsPane.installOutro', ', then pair below.')}
            </p>
            <MobileRelayBetaNotice />
          </div>
        </SearchableSetting>

        <SearchableSetting
          title={t(
            'auto.components.settings.MobileSettingsPane.49089c92b3',
            'Show Orca Mobile button'
          )}
          description={t(
            'auto.components.settings.MobileSettingsPane.682293cadf',
            'Show the Orca Mobile button at the top of the left sidebar.'
          )}
          keywords={getMobileSidebarShortcutSearchEntry().keywords}
        >
          {/* Why: the in-page removal toast points users to Settings > Mobile. */}
          <SettingsSwitchRow
            label={t(
              'auto.components.settings.MobileSettingsPane.49089c92b3',
              'Show Orca Mobile button'
            )}
            description={t(
              'auto.components.settings.MobileSettingsPane.d4f2b65f30',
              'Show the Orca Mobile shortcut in the sidebar.'
            )}
            checked={showMobileButton}
            onChange={() => updateSettings({ showMobileButton: !showMobileButton })}
          />
        </SearchableSetting>
      </SettingsGroup>

      <SettingsGroup>
        {remoteEnvironmentId !== null ? (
          !hostScope.available ? (
            <div className="py-4">
              <SettingsHostScopeUnavailableNotice />
            </div>
          ) : (
            <RemoteMobilePairingPane
              key={remoteEnvironmentId}
              environmentId={remoteEnvironmentId}
              autoGenerate={autoGenerate}
              onAutoGenerateConsumed={clearSettingsTarget}
            />
          )
        ) : (
          <MobilePane autoGenerate={autoGenerate} onAutoGenerateConsumed={clearSettingsTarget} />
        )}
      </SettingsGroup>
    </div>
  )
}
