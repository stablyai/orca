import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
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
import { PrivacyDiagnosticsSection } from './PrivacyDiagnosticsSection'
import { PRIVACY_SETTING_ANCHORS } from './privacy-search'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { appStoreActions } from '@/store/actions'

export type EnvBlockedReason = 'do_not_track' | 'orca_disabled' | 'ci'
export type BlockedReason = { kind: 'env'; reason: EnvBlockedReason }

type PrivacyPaneProps = {
  settings: GlobalSettings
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

export function PrivacyPane({ settings }: PrivacyPaneProps): React.JSX.Element {
  const t = useTranslate()
  const [consent, setConsent] = useState<TelemetryConsentState | null>(null)
  const [inFlight, setInFlight] = useState(false)
  const mountedRef = useMountedRef()
  const fetchSettings = appStoreActions.fetchSettings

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
  }, [settings.telemetry?.optedIn])

  const blocked = computeBlockedReason(consent)
  const toggleChecked = settings.telemetry?.optedIn === true

  const handleToggle = async (): Promise<void> => {
    if (blocked || inFlight) {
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

  return (
    <SettingsGroup id={PRIVACY_SETTING_ANCHORS.overview}>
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
              'Send anonymous feature usage and error counts to help improve Orca.'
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
          disabled={blocked !== null || inFlight}
          onCheckedChange={() => void handleToggle()}
        />
      </div>

      <div
        id={PRIVACY_SETTING_ANCHORS.credentials}
        data-settings-row=""
        className="flex items-center justify-between gap-4 py-2"
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <KeyRound className="size-4" />
            <Label>
              {t(
                'auto.components.settings.PrivacyPane.requireOsBackedTitle',
                'Require OS-backed protection for credentials'
              )}
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.PrivacyPane.requireOsBackedDescription',
              'On this desktop, refuse to save these unless an OS keychain can seal them: Linear, Jira, Bitbucket, Google, Telegram and Lark credentials, and DeepSeek, MiniMax, OpenCode Go, Composio and OpenAI-compatible speech API keys. Existing values stay unchanged when a save is refused. Not covered: other secrets, including the ZCode plan key, OpenAI speech key, Antigravity chat key and session cookies, and remote orcad/server hosts.'
            )}
          </p>
        </div>
        <Switch
          checked={settings.requireOsBackedCredentialProtection === true}
          aria-label={t(
            'auto.components.settings.PrivacyPane.requireOsBackedTitle',
            'Require OS-backed protection for credentials'
          )}
          onCheckedChange={(checked) =>
            void appStoreActions.updateSettings({
              requireOsBackedCredentialProtection: checked
            })
          }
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
