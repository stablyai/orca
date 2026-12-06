import { useState } from 'react'
import { Pause, Play, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  flushWakaTimeForHost,
  refreshWakaTimeTodayForHost,
  toggleWakaTimePauseForHost
} from '@/runtime/wakatime/wakatime-host-client'
import { setWakaTimeHostStatusSnapshot } from '@/runtime/wakatime/wakatime-status-store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WakaTimeSettings,
  WakaTimeStatusSnapshot
} from '../../../../../shared/wakatime/wakatime-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type WakaTimeDiagnosticsGroupProps = {
  target: RuntimeClientTarget
  waka: WakaTimeSettings
  snapshot: WakaTimeStatusSnapshot | null
  patchWakaTime: (patch: Partial<WakaTimeSettings>) => void
}

export function WakaTimeDiagnosticsGroup({
  target,
  waka,
  snapshot,
  patchWakaTime
}: WakaTimeDiagnosticsGroupProps): React.JSX.Element {
  const t = useTranslate()
  const [syncing, setSyncing] = useState(false)

  const handleSyncNow = async (): Promise<void> => {
    setSyncing(true)
    await runWithFinally(
      async () => {
        await flushWakaTimeForHost(target)
        const next = await refreshWakaTimeTodayForHost(target)
        if (next) {
          setWakaTimeHostStatusSnapshot(target, next)
        }
      },
      () => setSyncing(false)
    )
  }

  const handleTogglePause = async (): Promise<void> => {
    const next = await toggleWakaTimePauseForHost(target)
    if (next) {
      setWakaTimeHostStatusSnapshot(target, next)
    }
  }

  const summaryDescription = snapshot
    ? t('wakatime.settings.diagnosticsSummary', '{{sent}} sent · {{queued}} queued · {{state}}', {
        sent: snapshot.sentCountSession,
        queued: snapshot.queuedCount,
        state: snapshot.connectionState
      })
    : undefined

  return (
    <SettingsGroup
      title={t('wakatime.settings.diagnosticsTitle', 'Diagnostics & Live Pipeline')}
      description={summaryDescription}
      action={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleTogglePause()}
          >
            {snapshot?.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            {snapshot?.paused
              ? t('wakatime.actions.resumeShort', 'Resume')
              : t('wakatime.actions.pauseShort', 'Pause')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
          >
            <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {t('wakatime.actions.syncNow', 'Sync now')}
          </Button>
        </div>
      }
    >
      <SettingsSwitchRow
        label={t('wakatime.settings.debugLogging', 'Debug logging')}
        description={t(
          'wakatime.settings.debugLoggingDesc',
          'Log heartbeat pipeline transitions to the main process console.'
        )}
        checked={waka.debugLogging}
        onChange={() => patchWakaTime({ debugLogging: !waka.debugLogging })}
      />

      {snapshot?.lastError ? (
        <div data-settings-row="" className="py-2.5 text-xs text-destructive">
          {snapshot.lastError}
        </div>
      ) : null}

      {snapshot?.today &&
      (snapshot.today.projects.length > 0 || snapshot.today.categories.length > 0) ? (
        <div data-settings-row="" className="grid gap-4 py-3 sm:grid-cols-2">
          {snapshot.today.projects.length > 0 ? (
            <div className="space-y-1">
              <div className="text-2xs font-medium text-muted-foreground">
                {t('wakatime.statusBar.todayProjects', 'Today by project')}
              </div>
              {snapshot.today.projects.slice(0, 6).map((item) => (
                <div key={item.name} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-foreground">{item.name}</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {item.text}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {snapshot.today.categories.length > 0 ? (
            <div className="space-y-1">
              <div className="text-2xs font-medium text-muted-foreground">
                {t('wakatime.settings.todayCategories', 'Today by category')}
              </div>
              {snapshot.today.categories.slice(0, 6).map((item) => (
                <div key={item.name} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-foreground">{item.name}</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {item.text}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {snapshot && snapshot.recentEvents.length > 0 ? (
        <div data-settings-row="" className="space-y-1.5 py-3">
          <div className="text-2xs font-medium text-muted-foreground">
            {t('wakatime.settings.recentEvents', 'Recent pipeline events')}
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto scrollbar-sleek rounded-md border border-border bg-background/60 p-2 font-mono text-3xs">
            {snapshot.recentEvents.slice(0, 15).map((event) => (
              <div key={event.id} className="flex items-center justify-between gap-2">
                <span className="truncate text-foreground">
                  [{event.stage}] {event.source}: {event.entity}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {new Date(event.timestamp).toLocaleTimeString('en-US')}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {snapshot && snapshot.recentCliCalls.length > 0 ? (
        <div data-settings-row="" className="space-y-1.5 py-3">
          <div className="text-2xs font-medium text-muted-foreground">
            {t('wakatime.settings.recentCliCalls', 'Recent CLI calls')}
          </div>
          <div className="max-h-32 space-y-1 overflow-y-auto scrollbar-sleek rounded-md border border-border bg-background/60 p-2 font-mono text-3xs">
            {snapshot.recentCliCalls.map((call) => {
              const callLine = t(
                'wakatime.settings.cliCallLine',
                '{{kind}} · exit {{code}} · {{duration}}ms',
                {
                  kind: call.kind,
                  code: call.exitCode ?? 'err',
                  duration: call.durationMs
                }
              )
              return (
                <div key={call.id} className="flex items-center justify-between gap-2">
                  <span className="truncate text-foreground">
                    {callLine}
                    {call.heartbeatCount
                      ? ` (${t('wakatime.settings.cliCallHeartbeats', '{{count}} hb', { count: call.heartbeatCount })})`
                      : ''}
                    {call.error ? ` · ${call.error}` : ''}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {new Date(call.timestamp).toLocaleTimeString('en-US')}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </SettingsGroup>
  )
}
