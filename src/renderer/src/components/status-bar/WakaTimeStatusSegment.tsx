import { useState } from 'react'
import {
  AlertCircle,
  Clock,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Settings2,
  WifiOff
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  useWakaTimeStatus,
  setWakaTimeStatusSnapshot
} from '@/runtime/wakatime/wakatime-status-store'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeStatusSnapshot
} from '../../../../shared/wakatime/wakatime-types'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'

function formatCompactToday(snapshot: WakaTimeStatusSnapshot): string {
  if (!snapshot.enabled) {
    return 'Off'
  }
  if (snapshot.paused) {
    return 'Paused'
  }
  if (!snapshot.hasApiKey) {
    return 'WakaTime'
  }
  if (snapshot.cliState === 'downloading') {
    return 'Installing…'
  }
  if (snapshot.connectionState === 'invalid-key') {
    return 'Invalid key'
  }
  if (snapshot.connectionState === 'offline') {
    return snapshot.today?.text ? `${snapshot.today.text} (offline)` : 'Offline'
  }
  if (snapshot.today?.text) {
    return snapshot.today.text
  }
  return 'WakaTime'
}

function StatusIcon({ snapshot }: { snapshot: WakaTimeStatusSnapshot }): React.JSX.Element {
  if (snapshot.cliState === 'downloading' || snapshot.connectionState === 'sending') {
    return <Loader2 className="size-3 animate-spin" />
  }
  if (snapshot.paused) {
    return <Pause className="size-3" />
  }
  if (snapshot.connectionState === 'offline') {
    return <WifiOff className="size-3" />
  }
  if (
    snapshot.connectionState === 'invalid-key' ||
    snapshot.connectionState === 'config-error' ||
    snapshot.connectionState === 'error' ||
    snapshot.cliState === 'error'
  ) {
    return <AlertCircle className="size-3 text-destructive" />
  }
  return <Clock className="size-3" />
}

export function WakaTimeStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const rawSettings = useAppStore((s) => s.settings?.wakatime)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const snapshot = useWakaTimeStatus()
  const [isSyncing, setIsSyncing] = useState(false)

  if (isPairedWebClientWindow() || !window.api.wakatime) {
    return null
  }

  const settings = normalizeWakaTimeSettings(rawSettings, getDefaultWakaTimeSettings())
  if (!settings.statusBarEnabled || !snapshot) {
    return null
  }

  const label = settings.statusBarShowToday ? formatCompactToday(snapshot) : 'WakaTime'
  const activity = snapshot.currentActivity

  const handleTogglePause = async (): Promise<void> => {
    const next = await window.api.wakatime?.togglePause()
    if (next) {
      setWakaTimeStatusSnapshot(next)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    if (isSyncing) {
      return
    }
    setIsSyncing(true)
    await runWithFinally(
      async () => {
        await window.api.wakatime?.flush()
        const refreshed = await window.api.wakatime?.refreshToday()
        if (refreshed) {
          setWakaTimeStatusSnapshot(refreshed)
        }
      },
      () => setIsSyncing(false)
    )
  }

  const handleOpenSettings = (): void => {
    openSettingsTarget({ pane: 'hour-tracking', repoId: null })
    openSettingsPage()
  }

  const handleOpenDashboard = (): void => {
    openAppHttpLink('https://wakatime.com/dashboard')
  }

  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex h-5 max-w-[200px] items-center gap-1.5 rounded px-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label={t('wakatime.statusBar.ariaLabel', 'WakaTime: {{label}}', { label })}
            >
              <StatusIcon snapshot={snapshot} />
              <span className="truncate">{label}</span>
              {settings.statusBarShowActivity &&
              activity &&
              snapshot.enabled &&
              !snapshot.paused &&
              snapshot.hasApiKey ? (
                <span className="hidden truncate text-muted-foreground/70 xl:inline">
                  · {activity.entityLabel}
                </span>
              ) : null}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-xs">
          <div className="space-y-1 text-xs">
            <div className="font-medium">
              {t('wakatime.statusBar.tooltipTitle', 'WakaTime')}
              {snapshot.today?.text ? ` · ${snapshot.today.text}` : ''}
            </div>
            {!snapshot.hasApiKey ? (
              <div className="text-muted-foreground">
                {t('wakatime.statusBar.noKey', 'Click to configure your WakaTime API key.')}
              </div>
            ) : activity ? (
              <div className="text-muted-foreground">
                {activity.category}: {activity.entityLabel}
                {activity.project ? ` (${activity.project})` : ''}
              </div>
            ) : null}
            {snapshot.activeAgentCount > 0 ? (
              <div className="text-muted-foreground">
                {t('wakatime.statusBar.activeAgents', '{{count}} AI agent(s) actively tracked', {
                  count: snapshot.activeAgentCount
                })}
              </div>
            ) : null}
            {snapshot.relayActive ? (
              <div className="text-muted-foreground">
                {t('wakatime.statusBar.relayActive', 'Relay active · {{count}} open project(s)', {
                  count: snapshot.openProjectCount
                })}
              </div>
            ) : null}
            {snapshot.lastError ? (
              <div className="text-destructive">{snapshot.lastError}</div>
            ) : (
              <div className="text-muted-foreground">
                {snapshot.queuedCount > 0
                  ? t('wakatime.statusBar.queuedAndSent', '{{queued}} queued · {{sent}} sent', {
                      queued: snapshot.queuedCount,
                      sent: snapshot.sentCountSession
                    })
                  : t('wakatime.statusBar.sentSession', '{{sent}} heartbeats sent this session', {
                      sent: snapshot.sentCountSession
                    })}
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>

      <DropdownMenuContent side="top" align="end" sideOffset={6} className="w-64">
        <DropdownMenuLabel>
          <div className="flex items-center justify-between gap-2">
            <span>{t('wakatime.title', 'WakaTime')}</span>
            <span className="font-mono text-2xs font-normal text-muted-foreground">
              {snapshot.today?.text ??
                (snapshot.hasApiKey
                  ? t('wakatime.statusBar.zeroMins', '0 mins')
                  : t('hourTracking.providerStatus.notConfigured', 'Not configured'))}
            </span>
          </div>
        </DropdownMenuLabel>

        {activity ? (
          <div className="px-2 pb-1.5 text-2xs text-muted-foreground">
            <div className="truncate text-foreground">{activity.entityLabel}</div>
            <div className="truncate">
              {activity.category}
              {activity.project ? ` · ${activity.project}` : ''}
              {activity.branch ? ` (${activity.branch})` : ''}
            </div>
          </div>
        ) : null}

        {snapshot.today && snapshot.today.projects.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <div className="space-y-1 px-2 py-1.5">
              <div className="text-3xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('wakatime.statusBar.todayProjects', 'Today by project')}
              </div>
              {snapshot.today.projects.slice(0, 4).map((project) => (
                <div
                  key={project.name}
                  className="flex items-center justify-between gap-2 text-2xs"
                >
                  <span className="truncate text-foreground">{project.name}</span>
                  <span className="shrink-0 font-mono text-muted-foreground">{project.text}</span>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={() => void handleTogglePause()}>
          {snapshot.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {snapshot.paused
            ? t('wakatime.actions.resume', 'Resume tracking')
            : t('wakatime.actions.pause', 'Pause tracking')}
        </DropdownMenuItem>

        <DropdownMenuItem disabled={isSyncing} onSelect={() => void handleSyncNow()}>
          <RefreshCw className={`size-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          {t('wakatime.actions.syncNow', 'Sync now')}
        </DropdownMenuItem>

        <DropdownMenuItem onSelect={handleOpenDashboard}>
          <ExternalLink className="size-3.5" />
          {t('wakatime.actions.openDashboard', 'Open WakaTime dashboard')}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={handleOpenSettings}>
          <Settings2 className="size-3.5" />
          {t('wakatime.actions.openSettings', 'WakaTime settings')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
