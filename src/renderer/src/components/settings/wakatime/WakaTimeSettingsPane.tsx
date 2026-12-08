import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Stethoscope,
  Trash2,
  XCircle
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  clearWakaTimeApiKeyForHost,
  installWakaTimeCliForHost,
  runWakaTimeHealthCheckForHost,
  setWakaTimeApiKeyForHost
} from '@/runtime/wakatime/wakatime-host-client'
import {
  setWakaTimeHostStatusSnapshot,
  type WakaTimeHostStatusEntry
} from '@/runtime/wakatime/wakatime-status-store'
import {
  DEFAULT_WAKATIME_API_URL,
  normalizeWakaTimeSettings,
  type WakaTimeHealthCheckResult,
  type WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import type { HostSetting } from '../host-scope/use-host-setting'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { WakaTimeDiagnosticsGroup } from './WakaTimeDiagnosticsGroup'
import { WakaTimeOAuthTokenRow } from './WakaTimeOAuthTokenRow'
import { WakaTimeTimingGroup } from './WakaTimeTimingGroup'
import { WakaTimeTrackingGroup } from './WakaTimeTrackingGroup'

type WakaTimeSettingsPaneProps = {
  hostScope: SettingsHostScope
  hostLabel: string
  waka: WakaTimeSettings
  updateWakaTime: (next: WakaTimeSettings) => Promise<boolean>
  hostStatusEntry: WakaTimeHostStatusEntry
  settingState: HostSetting<WakaTimeSettings>['state']
}

export function WakaTimeSettingsPane({
  hostScope,
  hostLabel,
  waka,
  updateWakaTime,
  hostStatusEntry,
  settingState
}: WakaTimeSettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const target = hostScope.target
  const isRemoteHost = target.kind === 'environment'
  const snapshot = hostStatusEntry.snapshot

  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [apiUrlDraft, setApiUrlDraft] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState(false)
  const [keyError, setKeyError] = useState<string | null>(null)
  const [installingCli, setInstallingCli] = useState(false)
  const [checkingHealth, setCheckingHealth] = useState(false)
  const [healthResult, setHealthResult] = useState<WakaTimeHealthCheckResult | null>(null)

  const latestWakaRef = useRef(waka)
  latestWakaRef.current = waka
  const lastSavedWakaRef = useRef<WakaTimeSettings | null>(null)
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const inFlightSavesRef = useRef(0)

  useEffect(() => {
    if (inFlightSavesRef.current === 0) {
      lastSavedWakaRef.current = null
    }
  }, [waka])

  const apiUrlValue = apiUrlDraft ?? waka.apiUrl

  if (
    isRemoteHost &&
    (hostStatusEntry.status === 'unsupported' || settingState === 'unsupported')
  ) {
    return (
      <SettingsGroup title={t('wakatime.settings.connectionGroup', 'Connection & CLI')}>
        <p data-settings-row="" className="py-3 text-xs text-muted-foreground">
          {t(
            'wakatime.settings.remoteUnsupported',
            'Update Orca on {{host}} to configure WakaTime directly on that server. Until then, local WakaTime automatically tracks workspaces on {{host}}.',
            { host: hostLabel }
          )}
        </p>
      </SettingsGroup>
    )
  }

  if (isRemoteHost && (hostStatusEntry.status === 'unavailable' || settingState === 'error')) {
    return (
      <SettingsGroup title={t('wakatime.settings.connectionGroup', 'Connection & CLI')}>
        <p data-settings-row="" className="py-3 text-xs text-muted-foreground">
          {t(
            'wakatime.settings.remoteOffline',
            'Connect to {{host}} to view or change its WakaTime settings.',
            { host: hostLabel }
          )}
        </p>
      </SettingsGroup>
    )
  }

  if (isRemoteHost && (hostStatusEntry.status === 'loading' || settingState === 'loading')) {
    return (
      <SettingsGroup title={t('wakatime.settings.connectionGroup', 'Connection & CLI')}>
        <div
          data-settings-row=""
          className="flex items-center gap-2 py-3 text-xs text-muted-foreground"
        >
          <Loader2 className="size-3.5 animate-spin" />
          {t('wakatime.settings.remoteLoading', 'Loading WakaTime status from {{host}}…', {
            host: hostLabel
          })}
        </div>
      </SettingsGroup>
    )
  }

  const patchWakaTime = (patch: Partial<WakaTimeSettings>): Promise<boolean> => {
    inFlightSavesRef.current += 1
    const run = async (): Promise<boolean> => {
      try {
        const base = lastSavedWakaRef.current ?? latestWakaRef.current
        const next = normalizeWakaTimeSettings({ ...base, ...patch }, base)
        const ok = await updateWakaTime(next)
        if (ok) {
          lastSavedWakaRef.current = next
        }
        return ok
      } finally {
        inFlightSavesRef.current -= 1
      }
    }
    const resultPromise = saveQueueRef.current.then(run, run)
    saveQueueRef.current = resultPromise
    return resultPromise
  }

  const handleSaveApiKey = async (): Promise<void> => {
    const trimmed = apiKeyDraft.trim()
    if (!trimmed) {
      return
    }
    setSavingKey(true)
    setKeyError(null)
    await runWithFinally(
      async () => {
        try {
          const next = await setWakaTimeApiKeyForHost(target, trimmed)
          if (next) {
            setWakaTimeHostStatusSnapshot(target, next)
          }
          setApiKeyDraft('')
        } catch (error) {
          setKeyError(error instanceof Error ? error.message : String(error))
        }
      },
      () => setSavingKey(false)
    )
  }

  const handleClearApiKey = async (): Promise<void> => {
    setSavingKey(true)
    setKeyError(null)
    await runWithFinally(
      async () => {
        const next = await clearWakaTimeApiKeyForHost(target)
        if (next) {
          setWakaTimeHostStatusSnapshot(target, next)
        }
      },
      () => setSavingKey(false)
    )
  }

  const handleInstallCli = async (): Promise<void> => {
    setInstallingCli(true)
    await runWithFinally(
      async () => {
        const next = await installWakaTimeCliForHost(target)
        if (next) {
          setWakaTimeHostStatusSnapshot(target, next)
        }
      },
      () => setInstallingCli(false)
    )
  }

  const handleHealthCheck = async (): Promise<void> => {
    setCheckingHealth(true)
    await runWithFinally(
      async () => {
        const result = await runWakaTimeHealthCheckForHost(target)
        if (result) {
          setHealthResult(result)
        }
      },
      () => setCheckingHealth(false)
    )
  }

  const keySourceLabel = snapshot
    ? snapshot.apiKeySource === 'orca'
      ? t('wakatime.keySource.orca', 'Stored encrypted in Orca')
      : snapshot.apiKeySource === 'env'
        ? t('wakatime.keySource.env', 'Using WAKATIME_API_KEY')
        : snapshot.apiKeySource === 'wakatime-cfg'
          ? t('wakatime.keySource.cfg', 'Using ~/.wakatime.cfg')
          : snapshot.apiKeySource === 'vault'
            ? t('wakatime.keySource.vault', 'Using vault command from ~/.wakatime.cfg')
            : isRemoteHost
              ? t(
                  'wakatime.keySource.noneRemote',
                  'Not configured on {{host}} (local WakaTime tracks its workspaces as fallback)',
                  { host: hostLabel }
                )
              : t('wakatime.keySource.none', 'Not configured')
    : t('wakatime.keySource.loading', 'Checking…')

  const connectionDescription = isRemoteHost
    ? t(
        'wakatime.settings.connectionGroupDescriptionRemote',
        'Runs wakatime-cli directly on {{host}} using its own ~/.wakatime.cfg and offline queue. When configured here, workspaces on {{host}} track remotely without duplicating with this computer.',
        { host: hostLabel }
      )
    : t(
        'wakatime.settings.connectionGroupDescription',
        'Uses wakatime-cli directly so heartbeats share your local offline queue and ~/.wakatime.cfg. Remote workspaces without remote WakaTime configured also track here automatically.'
      )

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('wakatime.settings.connectionGroup', 'Connection & CLI')}
        description={connectionDescription}
      >
        <SettingsSwitchRow
          label={t('wakatime.settings.enableTitle', 'Enable WakaTime tracking')}
          description={t(
            'wakatime.settings.enableDescription',
            'Track coding, terminal, agent, diff review, and browsing time across local and remote workspaces.'
          )}
          checked={waka.enabled}
          onChange={() => void patchWakaTime({ enabled: !waka.enabled })}
        />

        <SettingsRow
          label={t('wakatime.settings.apiKeyTitle', 'API key')}
          description={keySourceLabel}
          alignTop
          control={
            <div className="flex flex-col items-end gap-1.5">
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  variant="code"
                  value={apiKeyDraft}
                  onChange={(event) => setApiKeyDraft(event.target.value)}
                  placeholder={
                    snapshot?.hasApiKey
                      ? t('wakatime.settings.apiKeyReplacePlaceholder', 'Enter new API key…')
                      : t(
                          'wakatime.settings.apiKeyPlaceholder',
                          'waka_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
                        )
                  }
                  className="h-8 w-64"
                  aria-invalid={keyError !== null}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={savingKey || !apiKeyDraft.trim()}
                  onClick={() => void handleSaveApiKey()}
                >
                  {savingKey ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  {t('wakatime.actions.save', 'Save')}
                </Button>
                {snapshot?.apiKeySource === 'orca' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={savingKey}
                    onClick={() => void handleClearApiKey()}
                    aria-label={t('wakatime.actions.clearKey', 'Clear stored API key')}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </div>
              {keyError ? <p className="text-2xs text-destructive">{keyError}</p> : null}
            </div>
          }
        />

        <WakaTimeOAuthTokenRow target={target} snapshot={snapshot} />

        <SettingsRow
          label={t('wakatime.settings.apiUrlTitle', 'API URL')}
          description={t(
            'wakatime.settings.apiUrlDescription',
            'Leave blank for default ({{defaultUrl}}) or ~/.wakatime.cfg. Supports Wakapi and self-hosted endpoints.',
            { defaultUrl: DEFAULT_WAKATIME_API_URL }
          )}
          control={
            <Input
              type="url"
              variant="code"
              value={apiUrlValue}
              onChange={(event) => setApiUrlDraft(event.target.value)}
              onBlur={() => {
                if (apiUrlDraft === null) {
                  return
                }
                const trimmed = apiUrlDraft.trim()
                setApiUrlDraft(null)
                if (trimmed !== waka.apiUrl) {
                  void patchWakaTime({ apiUrl: trimmed })
                }
              }}
              placeholder={DEFAULT_WAKATIME_API_URL}
              className="h-8 w-64"
            />
          }
        />

        <SettingsRow
          label={t('wakatime.settings.cliTitle', 'wakatime-cli')}
          description={
            snapshot?.cliPath
              ? `${snapshot.cliVersion ?? 'installed'} · ${snapshot.cliPath}`
              : snapshot?.cliState === 'downloading'
                ? t('wakatime.settings.cliDownloading', 'Downloading wakatime-cli…')
                : t(
                    'wakatime.settings.cliMissing',
                    'Downloaded automatically on first heartbeat, or install now.'
                  )
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={installingCli}
                onClick={() => void handleInstallCli()}
              >
                {installingCli ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
                {snapshot?.cliPath
                  ? t('wakatime.actions.reinstallCli', 'Update CLI')
                  : t('wakatime.actions.installCli', 'Install CLI')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={checkingHealth}
                onClick={() => void handleHealthCheck()}
              >
                {checkingHealth ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Stethoscope className="size-3.5" />
                )}
                {t('wakatime.actions.healthCheck', 'Health check')}
              </Button>
            </div>
          }
        />

        {healthResult ? (
          <div data-settings-row="" className="space-y-1.5 py-3">
            {healthResult.items.map((item) => (
              <div key={item.id} className="flex items-start gap-2 text-xs">
                {item.status === 'ok' ? (
                  <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-foreground" />
                ) : item.status === 'warn' ? (
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                )}
                <div className="min-w-0">
                  <span className="font-medium text-foreground">{item.label}: </span>
                  <span className="break-all font-mono text-2xs text-muted-foreground">
                    {item.detail}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </SettingsGroup>

      <WakaTimeTrackingGroup target={target} waka={waka} patchWakaTime={patchWakaTime} />

      <WakaTimeTimingGroup isRemoteHost={isRemoteHost} waka={waka} patchWakaTime={patchWakaTime} />

      <WakaTimeDiagnosticsGroup
        target={target}
        waka={waka}
        snapshot={snapshot}
        patchWakaTime={patchWakaTime}
      />
    </div>
  )
}
