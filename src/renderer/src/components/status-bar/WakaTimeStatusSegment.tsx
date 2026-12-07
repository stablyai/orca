import { useState } from 'react'
import {
  AlertCircle,
  Clock,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Server,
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
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  flushWakaTimeForHost,
  getWakaTimeHostKey,
  refreshWakaTimeTodayForHost,
  toggleWakaTimePauseForHost
} from '@/runtime/wakatime/wakatime-host-client'
import { resolveActiveWakaTimeTarget } from '@/runtime/wakatime/wakatime-host-routing'
import {
  getWakaTimeHostStatusEntry,
  setWakaTimeHostStatusSnapshot,
  useAllWakaTimeHostStatuses
} from '@/runtime/wakatime/wakatime-status-store'
import { isConnectedRuntimeHostState } from '../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeStatusSnapshot
} from '../../../../shared/wakatime/wakatime-types'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { formatCompactWakaTimeToday, WakaTimeStatusHostMenu } from './WakaTimeStatusHostMenu'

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
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const activeEnvironmentId = useWorkspaceRuntimeEnvironmentId(activeWorktreeId)
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const allHostStatuses = useAllWakaTimeHostStatuses()
  const [inspectedHostKey, setInspectedHostKey] = useState<string | null>(null)
  const [isSyncing, setIsSyncing] = useState(false)

  if (isPairedWebClientWindow() || !window.api.wakatime) {
    return null
  }

  const settings = normalizeWakaTimeSettings(rawSettings, getDefaultWakaTimeSettings())
  const doesRemoteOwn = (envId: string): boolean => {
    const entry = allHostStatuses.get(envId)
    return (
      entry?.status === 'ready' &&
      entry.snapshot?.enabled === true &&
      entry.snapshot?.hasApiKey === true
    )
  }

  const activeTarget = resolveActiveWakaTimeTarget(activeEnvironmentId, doesRemoteOwn)
  const activeHostKey = getWakaTimeHostKey(activeTarget)
  const activeSnapshot =
    allHostStatuses.get(activeHostKey)?.snapshot ?? allHostStatuses.get('local')?.snapshot ?? null

  if (!settings.statusBarEnabled || !activeSnapshot) {
    return null
  }

  const connectedRemoteHosts = runtimeEnvironments.filter((env) =>
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(runtimeStatuses.get(env.id)))
  )

  const displayedTarget: RuntimeClientTarget =
    inspectedHostKey &&
    inspectedHostKey !== 'local' &&
    connectedRemoteHosts.some((env) => env.id === inspectedHostKey)
      ? { kind: 'environment', environmentId: inspectedHostKey }
      : inspectedHostKey === 'local'
        ? { kind: 'local' }
        : activeTarget
  const displayedHostKey = getWakaTimeHostKey(displayedTarget)
  const displayedEntry = allHostStatuses.get(displayedHostKey)
  const displayedSnapshot = displayedEntry?.snapshot ?? null

  const getHostName = (target: RuntimeClientTarget): string => {
    if (target.kind === 'local') {
      return t('wakatime.statusBar.localHost', 'Local')
    }
    return (
      runtimeEnvironments.find((env) => env.id === target.environmentId)?.name ??
      target.environmentId
    )
  }

  const activeHostName = getHostName(activeTarget)
  const displayedHostName = getHostName(displayedTarget)
  const activeRemoteFallbackName =
    activeEnvironmentId && activeTarget.kind === 'local'
      ? (runtimeEnvironments.find((env) => env.id === activeEnvironmentId)?.name ??
        activeEnvironmentId)
      : null

  const label = settings.statusBarShowToday
    ? formatCompactWakaTimeToday(activeSnapshot)
    : 'WakaTime'
  const activeActivity = activeSnapshot.currentActivity
  const displayedActivity = displayedSnapshot?.currentActivity ?? null
  const canControlDisplayed =
    displayedTarget.kind === 'local' ||
    (displayedEntry?.status === 'ready' && Boolean(displayedSnapshot))

  const applyTargetSnapshotIfActive = (
    target: RuntimeClientTarget,
    next: WakaTimeStatusSnapshot | null
  ): void => {
    if (!next) {
      return
    }
    if (target.kind === 'local' || getWakaTimeHostStatusEntry(target).status === 'ready') {
      setWakaTimeHostStatusSnapshot(target, next)
    }
  }

  const handleTogglePause = async (): Promise<void> => {
    const target = displayedTarget
    try {
      const next = await toggleWakaTimePauseForHost(target)
      applyTargetSnapshotIfActive(target, next)
    } catch {
      // Host became unreachable; status stream reflects the latest connection state.
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    if (isSyncing) {
      return
    }
    const target = displayedTarget
    setIsSyncing(true)
    await runWithFinally(
      async () => {
        try {
          await flushWakaTimeForHost(target)
          const refreshed = await refreshWakaTimeTodayForHost(target)
          applyTargetSnapshotIfActive(target, refreshed)
        } catch {
          // Host became unreachable; status stream reflects the latest connection state.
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
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (!open) {
          setInspectedHostKey(null)
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex h-5 max-w-[240px] items-center gap-1.5 rounded px-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label={t('wakatime.statusBar.ariaLabel', 'WakaTime: {{label}}', { label })}
            >
              <StatusIcon snapshot={activeSnapshot} />
              {activeTarget.kind === 'environment' ? (
                <Server className="size-2.5 shrink-0 text-muted-foreground/80" />
              ) : null}
              <span className="truncate">{label}</span>
              {settings.statusBarShowActivity &&
              activeActivity &&
              activeSnapshot.enabled &&
              !activeSnapshot.paused &&
              activeSnapshot.hasApiKey ? (
                <span className="hidden truncate text-muted-foreground/70 xl:inline">
                  · {activeActivity.entityLabel}
                </span>
              ) : null}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-xs">
          <div className="space-y-1 text-xs">
            <div className="font-medium">
              {t('wakatime.statusBar.tooltipTitle', 'WakaTime')}
              {activeTarget.kind === 'environment' ? ` (${activeHostName})` : ''}
              {activeSnapshot.today?.text ? ` · ${activeSnapshot.today.text}` : ''}
            </div>
            {activeRemoteFallbackName ? (
              <div className="text-muted-foreground">
                {t(
                  'wakatime.statusBar.remoteFallbackHint',
                  'Tracking {{host}} via local WakaTime',
                  { host: activeRemoteFallbackName }
                )}
              </div>
            ) : null}
            {!activeSnapshot.hasApiKey ? (
              <div className="text-muted-foreground">
                {t('wakatime.statusBar.noKey', 'Click to configure your WakaTime API key.')}
              </div>
            ) : activeActivity ? (
              <div className="text-muted-foreground">
                {activeActivity.category}: {activeActivity.entityLabel}
                {activeActivity.project ? ` (${activeActivity.project})` : ''}
              </div>
            ) : null}
            {activeSnapshot.activeAgentCount > 0 ? (
              <div className="text-muted-foreground">
                {t('wakatime.statusBar.activeAgents', '{{count}} AI agent(s) actively tracked', {
                  count: activeSnapshot.activeAgentCount
                })}
              </div>
            ) : null}
            {activeSnapshot.relayActive ? (
              <div className="text-muted-foreground">
                {activeSnapshot.relayTargetMode === 'selected'
                  ? activeSnapshot.relayProjects && activeSnapshot.relayProjects.length > 0
                    ? t('wakatime.statusBar.relayActiveSelected', 'Relay active · {{projects}}', {
                        projects:
                          activeSnapshot.relayProjects.length <= 2
                            ? activeSnapshot.relayProjects.join(', ')
                            : `${activeSnapshot.relayProjects.slice(0, 2).join(', ')} +${activeSnapshot.relayProjects.length - 2}`
                      })
                    : t(
                        'wakatime.statusBar.relayActiveNoProjects',
                        'Relay active · No projects selected'
                      )
                  : t(
                      'wakatime.statusBar.relayActive',
                      'Relay active · {{count}} open project(s)',
                      {
                        count: activeSnapshot.openProjectCount
                      }
                    )}
              </div>
            ) : null}
            {activeSnapshot.lastError ? (
              <div className="text-destructive">{activeSnapshot.lastError}</div>
            ) : (
              <div className="text-muted-foreground">
                {activeSnapshot.queuedCount > 0
                  ? t('wakatime.statusBar.queuedAndSent', '{{queued}} queued · {{sent}} sent', {
                      queued: activeSnapshot.queuedCount,
                      sent: activeSnapshot.sentCountSession
                    })
                  : t('wakatime.statusBar.sentSession', '{{sent}} heartbeats sent this session', {
                      sent: activeSnapshot.sentCountSession
                    })}
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>

      <DropdownMenuContent side="top" align="end" sideOffset={6} className="w-72">
        <DropdownMenuLabel>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">
              {t('wakatime.title', 'WakaTime')}
              {connectedRemoteHosts.length > 0 ? ` · ${displayedHostName}` : ''}
            </span>
            <span className="shrink-0 font-mono text-2xs font-normal text-muted-foreground">
              {displayedSnapshot
                ? (displayedSnapshot.today?.text ??
                  (displayedSnapshot.hasApiKey
                    ? displayedSnapshot.lastError
                      ? t('wakatime.statusBar.hostUnavailable', 'Unavailable')
                      : t('wakatime.statusBar.hostLoading', 'Loading...')
                    : t('hourTracking.providerStatus.notConfigured', 'Not configured')))
                : displayedEntry?.status === 'unavailable' ||
                    displayedEntry?.status === 'unsupported'
                  ? t('wakatime.statusBar.hostUnavailable', 'Unavailable')
                  : t('wakatime.statusBar.hostLoading', 'Loading...')}
            </span>
          </div>
        </DropdownMenuLabel>

        {displayedActivity ? (
          <div className="px-2 pb-1.5 text-2xs text-muted-foreground">
            <div className="truncate text-foreground">{displayedActivity.entityLabel}</div>
            <div className="truncate">
              {displayedActivity.category}
              {displayedActivity.project ? ` · ${displayedActivity.project}` : ''}
              {displayedActivity.branch ? ` (${displayedActivity.branch})` : ''}
            </div>
          </div>
        ) : null}

        {displayedSnapshot?.today && displayedSnapshot.today.projects.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <div className="space-y-1 px-2 py-1.5">
              <div className="text-3xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('wakatime.statusBar.todayProjects', 'Today by project')}
              </div>
              {displayedSnapshot.today.projects.slice(0, 4).map((project) => (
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

        <WakaTimeStatusHostMenu
          connectedRemoteHosts={connectedRemoteHosts}
          allHostStatuses={allHostStatuses}
          displayedHostKey={displayedHostKey}
          onSelectHostKey={setInspectedHostKey}
        />

        <DropdownMenuSeparator />

        <DropdownMenuItem disabled={!canControlDisplayed} onSelect={() => void handleTogglePause()}>
          {displayedSnapshot?.paused ? (
            <Play className="size-3.5" />
          ) : (
            <Pause className="size-3.5" />
          )}
          {displayedSnapshot?.paused
            ? t('wakatime.actions.resume', 'Resume tracking')
            : t('wakatime.actions.pause', 'Pause tracking')}
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={isSyncing || !canControlDisplayed}
          onSelect={() => void handleSyncNow()}
        >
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
