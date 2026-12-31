import { useEffect, useMemo, useState } from 'react'
import { accountOn, usePhoneAccountState } from '../../account/phone-account'
import {
  canCheckForAppUpdates,
  installedAppVersion,
  installedAppVersionLabel,
  useAppUpdateState
} from '../../app-update/app-update-runtime'
import {
  loadPendingHostCredentialCleanup,
  subscribePendingHostCredentialCleanup,
  type PendingHostCredentialCleanup
} from '../../host-credentials/host-credential-cleanup'
import { useMobileUiLanguagePreference } from '../../i18n/ui-language-preference'
import { hasPhoneSpeech } from '../../settings/phone-speech'
import { useTailscaleState } from '../../tailscale/use-tailscale'
import { useMobileAppearancePreference } from '../../theme/mobile-appearance'
import type { BridgeAppSettings } from '../bridge/app-page/bridge-app-settings'

const NOTHING_PENDING: PendingHostCredentialCleanup = { ids: [], storageUnreadable: false }

export function useAppSettingsFacts(showTailscale: boolean): BridgeAppSettings {
  const state = useTailscaleState()
  const tailscaleState = showTailscale ? state : undefined
  const appearance = useMobileAppearancePreference()
  const language = useMobileUiLanguagePreference()
  const { available, checking, lastCheckedAt } = useAppUpdateState()
  const newVersion = available?.version ?? null
  const account = accountOn(usePhoneAccountState())
  const [cleanup, setCleanup] = useState(NOTHING_PENDING)
  useEffect(() => {
    let latest = 0
    const read = (): void => {
      const read = ++latest
      void loadPendingHostCredentialCleanup().then((next) => {
        if (read === latest) {
          setCleanup(next)
        }
      })
    }
    read()
    const stop = subscribePendingHostCredentialCleanup(read)
    return () => {
      latest = -1
      stop()
    }
  }, [])
  const signedIn = account?.account?.email ?? null
  const signedOut = account?.signedOutByService === true
  const known = account !== null
  return useMemo(
    () => ({
      appearance,
      language,
      ...(installedAppVersion === null ? {} : { version: installedAppVersion }),
      versionLabel: installedAppVersionLabel,
      appUpdate: {
        canCheck: canCheckForAppUpdates,
        checking,
        lastCheckedAt,
        available: newVersion
      },
      phoneSpeech: hasPhoneSpeech(),
      ...(tailscaleState === undefined ? {} : { tailscaleState }),
      ...(known ? { account: { email: signedIn, signedOut } } : {}),
      credentialCleanup: {
        ids: cleanup.ids.slice(0, 64),
        storageUnreadable: cleanup.storageUnreadable
      }
    }),
    [
      appearance,
      checking,
      cleanup,
      known,
      language,
      lastCheckedAt,
      newVersion,
      signedIn,
      signedOut,
      tailscaleState
    ]
  )
}
