import { useState } from 'react'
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
  setWakaTimeStatusSnapshot,
  useWakaTimeStatus
} from '@/runtime/wakatime/wakatime-status-store'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  DEFAULT_WAKATIME_API_URL,
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeHealthCheckResult,
  type WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { WakaTimeDiagnosticsGroup } from './WakaTimeDiagnosticsGroup'
import { WakaTimeOAuthTokenRow } from './WakaTimeOAuthTokenRow'
import { WakaTimeTrackingGroup } from './WakaTimeTrackingGroup'

type WakaTimeSettingsPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

export function WakaTimeSettingsPane({
  settings,
  updateSettings
}: WakaTimeSettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const waka = normalizeWakaTimeSettings(settings.wakatime, getDefaultWakaTimeSettings())
  const snapshot = useWakaTimeStatus()

  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [apiUrlDraft, setApiUrlDraft] = useState(waka.apiUrl)
  const [excludeDraft, setExcludeDraft] = useState(waka.excludePatterns.join(', '))
  const [savingKey, setSavingKey] = useState(false)
  const [keyError, setKeyError] = useState<string | null>(null)
  const [installingCli, setInstallingCli] = useState(false)
  const [checkingHealth, setCheckingHealth] = useState(false)
  const [healthResult, setHealthResult] = useState<WakaTimeHealthCheckResult | null>(null)

  const patchWakaTime = (patch: Partial<WakaTimeSettings>): void => {
    void updateSettings({
      wakatime: normalizeWakaTimeSettings({ ...waka, ...patch }, waka)
    })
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
          const next = await window.api.wakatime?.setApiKey(trimmed)
          if (next) {
            setWakaTimeStatusSnapshot(next)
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
        const next = await window.api.wakatime?.clearApiKey()
        if (next) {
          setWakaTimeStatusSnapshot(next)
        }
      },
      () => setSavingKey(false)
    )
  }

  const handleInstallCli = async (): Promise<void> => {
    setInstallingCli(true)
    await runWithFinally(
      async () => {
        const next = await window.api.wakatime?.installCli()
        if (next) {
          setWakaTimeStatusSnapshot(next)
        }
      },
      () => setInstallingCli(false)
    )
  }

  const handleHealthCheck = async (): Promise<void> => {
    setCheckingHealth(true)
    await runWithFinally(
      async () => {
        const result = await window.api.wakatime?.healthCheck()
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
            : t('wakatime.keySource.none', 'Not configured')
    : t('wakatime.keySource.loading', 'Checking…')

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('wakatime.settings.connectionGroup', 'Connection & CLI')}
        description={t(
          'wakatime.settings.connectionGroupDescription',
          'Uses wakatime-cli directly so heartbeats share your local offline queue and ~/.wakatime.cfg.'
        )}
      >
        <SettingsSwitchRow
          label={t('wakatime.settings.enableTitle', 'Enable WakaTime tracking')}
          description={t(
            'wakatime.settings.enableDescription',
            'Track coding, terminal, agent, diff review, and browsing time across local and remote workspaces.'
          )}
          checked={waka.enabled}
          onChange={() => patchWakaTime({ enabled: !waka.enabled })}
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

        <WakaTimeOAuthTokenRow snapshot={snapshot} />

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
              value={apiUrlDraft}
              onChange={(event) => setApiUrlDraft(event.target.value)}
              onBlur={() => {
                if (apiUrlDraft.trim() !== waka.apiUrl) {
                  patchWakaTime({ apiUrl: apiUrlDraft.trim() })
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

      <WakaTimeTrackingGroup waka={waka} patchWakaTime={patchWakaTime} />

      <SettingsGroup title={t('wakatime.settings.statusBarAndTiming', 'Status Bar & Timing')}>
        <SettingsSwitchRow
          label={t('wakatime.settings.statusBarEnabled', 'Show in status bar')}
          checked={waka.statusBarEnabled}
          onChange={() => patchWakaTime({ statusBarEnabled: !waka.statusBarEnabled })}
        />
        <SettingsSwitchRow
          label={t('wakatime.settings.statusBarShowToday', "Show today's total")}
          checked={waka.statusBarShowToday}
          onChange={() => patchWakaTime({ statusBarShowToday: !waka.statusBarShowToday })}
        />
        <SettingsSwitchRow
          label={t('wakatime.settings.statusBarShowActivity', 'Show active file in status bar')}
          checked={waka.statusBarShowActivity}
          onChange={() => patchWakaTime({ statusBarShowActivity: !waka.statusBarShowActivity })}
        />
        <SettingsRow
          label={t('wakatime.settings.heartbeatInterval', 'Heartbeat interval (seconds)')}
          description={t(
            'wakatime.settings.heartbeatIntervalDesc',
            'Minimum interval between repeated heartbeats for the same entity (30 to 600s).'
          )}
          control={
            <Input
              type="number"
              variant="code"
              min={30}
              max={600}
              value={waka.heartbeatIntervalSeconds}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10)
                if (Number.isFinite(parsed)) {
                  patchWakaTime({ heartbeatIntervalSeconds: parsed })
                }
              }}
              className="h-8 w-24"
            />
          }
        />
        <SettingsRow
          label={t('wakatime.settings.flushInterval', 'Batch flush interval (seconds)')}
          description={t(
            'wakatime.settings.flushIntervalDesc',
            'How often queued heartbeats are batched and sent to wakatime-cli (10 to 120s). File saves flush immediately.'
          )}
          control={
            <Input
              type="number"
              variant="code"
              min={10}
              max={120}
              value={waka.flushIntervalSeconds}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10)
                if (Number.isFinite(parsed)) {
                  patchWakaTime({ flushIntervalSeconds: parsed })
                }
              }}
              className="h-8 w-24"
            />
          }
        />
        <SettingsRow
          label={t('wakatime.settings.excludePatterns', 'Excluded path segments')}
          description={t(
            'wakatime.settings.excludePatternsDesc',
            'Comma-separated folder or file names skipped from file heartbeats.'
          )}
          control={
            <Input
              type="text"
              variant="code"
              value={excludeDraft}
              onChange={(event) => setExcludeDraft(event.target.value)}
              onBlur={() => {
                const parsed = excludeDraft
                  .split(',')
                  .map((item) => item.trim())
                  .filter((item) => item.length > 0)
                patchWakaTime({ excludePatterns: parsed })
              }}
              className="h-8 w-64"
            />
          }
        />
      </SettingsGroup>

      <WakaTimeDiagnosticsGroup waka={waka} snapshot={snapshot} patchWakaTime={patchWakaTime} />
    </div>
  )
}
