import { allowBackgroundTelemetry } from '../../../../../shared/privacy/privacy-policy'
import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TelemetryConsentState } from '../../../../../shared/telemetry/telemetry-consent-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import {
  PRIVACY_URL,
  getConsentState,
  setOptIn as telemetrySetOptIn
} from '../../../diagnostics/telemetry/telemetry'
import { useAppStore } from '../../../store/index'
import { PrivacyDiagnosticsSection } from './PrivacyDiagnosticsSection'
import { PRIVACY_SETTING_ANCHORS, privacyModeTitle, privacyModeDescription } from './privacy-search'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  useHostSetting,
  useSettingsHostLabel,
  getHostSettingUnsupportedNote
} from '../host-scope/use-host-setting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

export type EnvBlockedReason = 'do_not_track' | 'orca_disabled' | 'ci'
export type BlockedReason = { kind: 'env'; reason: EnvBlockedReason }

type PrivacyPaneProps = {
  settings: GlobalSettings
  hostScope: SettingsHostScope
}

const PRIVACY_PANE_BLOCKED_HELPER_ID = 'privacy-pane-blocked-helper'

export function isEnvBlocked(consent: TelemetryConsentState | null): consent is {
  effective: 'disabled'
  reason: EnvBlockedReason
} {
  return (
    consent?.effective === 'disabled' &&
    (consent.reason === 'do_not_track' ||
      consent.reason === 'orca_disabled' ||
      consent.reason === 'ci')
  )
}

export function envVarNameForReason(reason: EnvBlockedReason): string {
  if (reason === 'do_not_track') {
    return 'DO_NOT_TRACK'
  }
  if (reason === 'orca_disabled') {
    return 'ORCA_TELEMETRY_DISABLED'
  }
  return 'CI'
}

export function computeBlockedReason(consent: TelemetryConsentState | null): BlockedReason | null {
  if (isEnvBlocked(consent)) {
    return { kind: 'env', reason: consent.reason }
  }
  return null
}

export function PrivacyPane({ settings, hostScope }: PrivacyPaneProps): React.JSX.Element {
  const t = useTranslate()
  const [consent, setConsent] = useState<TelemetryConsentState | null>(null)
  const [inFlight, setInFlight] = useState(false)
  const [savingMode, setSavingMode] = useState(false)
  const mountedRef = useMountedRef()
  const fetchSettings = useAppStore((s) => s.fetchSettings)
  const updateSettings = useAppStore((s) => s.updateSettingsOrThrow)
  const privacyModeEnabled = !allowBackgroundTelemetry(settings)
  const hostName = useSettingsHostLabel(hostScope.target)
  const {
    setting: hostPrivacy,
    readOnly,
    update: updateHostPrivacy
  } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'privacyModeEnabled',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: t('settings.privacyMode.saveFailed', 'Could not save Privacy mode.')
  })
  const hostPrivacyEnabled = hostPrivacy.state === 'ready' && hostPrivacy.value

  useEffect(() => {
    let stale = false
    void getConsentState().then((state) => {
      if (!stale) {
        setConsent(state)
      }
    })
    return () => {
      stale = true
    }
  }, [settings.telemetry?.optedIn, privacyModeEnabled])

  const blocked = computeBlockedReason(consent)
  const toggleChecked = !privacyModeEnabled && settings.telemetry?.optedIn === true

  const handleToggle = async (): Promise<void> => {
    if (privacyModeEnabled || blocked || inFlight) {
      return
    }
    setInFlight(true)
    try {
      await telemetrySetOptIn(!toggleChecked)
      await fetchSettings()
    } finally {
      if (mountedRef.current) {
        setInFlight(false)
      }
    }
  }

  const togglePrivacyMode = (): void => {
    setSavingMode(true)
    void updateHostPrivacy(!hostPrivacyEnabled).finally(() => {
      if (mountedRef.current) {
        setSavingMode(false)
      }
    })
  }

  return (
    <SettingsGroup id={PRIVACY_SETTING_ANCHORS.overview}>
      <div id={PRIVACY_SETTING_ANCHORS.mode}>
        <SettingsSwitchRow
          label={privacyModeTitle(t)}
          description={
            hostPrivacy.state === 'unsupported' || readOnly
              ? getHostSettingUnsupportedNote(hostName, t)
              : privacyModeDescription(t)
          }
          checked={hostPrivacyEnabled}
          disabled={hostPrivacy.state !== 'ready' || readOnly || savingMode || inFlight}
          onChange={togglePrivacyMode}
        />
      </div>
      <div
        id={PRIVACY_SETTING_ANCHORS.usageData}
        data-settings-row=""
        className="flex items-center justify-between gap-4 py-2"
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            <Label>
              {t('auto.components.settings.PrivacyPane.fe904ac984', 'Share anonymous usage data')}
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.PrivacyPane.8bfdd23a88',
              'Help us figure out what to build next. Orca sends anonymous counts of which features you use and where things break.'
            )}{' '}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={(event) => openAppHttpLink(PRIVACY_URL, { event })}
            >
              {t('auto.components.settings.PrivacyPane.77410e0566', 'Privacy policy')}
            </button>
          </p>
        </div>
        <Switch
          checked={toggleChecked}
          aria-label={t(
            'auto.components.settings.PrivacyPane.fe904ac984',
            'Share anonymous usage data'
          )}
          aria-describedby={blocked ? PRIVACY_PANE_BLOCKED_HELPER_ID : undefined}
          disabled={privacyModeEnabled || savingMode || blocked !== null || inFlight}
          onCheckedChange={() => void handleToggle()}
        />
      </div>

      {blocked ? <BlockedHelper blocked={blocked} id={PRIVACY_PANE_BLOCKED_HELPER_ID} /> : null}
      <PrivacyDiagnosticsSection />
    </SettingsGroup>
  )
}

function BlockedHelper({ blocked, id }: { blocked: BlockedReason; id: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div id={id} className="pb-2 text-xs text-muted-foreground">
      {blocked.reason === 'ci' ? (
        <p>
          {t(
            'auto.components.settings.PrivacyPane.e3970bbbf5',
            'Telemetry is disabled because a CI environment variable is set. Unset it and restart.'
          )}
        </p>
      ) : (
        <p>
          {t('auto.components.settings.PrivacyPane.79a0f3c16c', 'Telemetry is disabled by the')}{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
            {envVarNameForReason(blocked.reason)}
          </code>{' '}
          {t(
            'auto.components.settings.PrivacyPane.36e0e2e63b',
            'environment variable. Unset it and restart to re-enable.'
          )}
        </p>
      )}
    </div>
  )
}
