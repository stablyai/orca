import type {
  PtyManagementOlderHost,
  PtyManagementSession
} from '../../../../../../preload/api/terminal/pty-management-api'
import { LoaderCircle, RefreshCw, RotateCw, Trash2 } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { ManageSessionsRow } from './ManageSessionsRow'
import type { PendingSessionKill } from './ManageSessionKillDialog'
import { useTranslate } from '@/i18n/use-translate'

type ManageSessionsTableProps = {
  sessions: PtyManagementSession[]
  olderHosts: PtyManagementOlderHost[]
  hasLoadedOnce: boolean
  listingIncomplete?: boolean
  sessionCount: number
  degraded?: boolean
  isBusy: boolean
  isRefreshing: boolean
  daemonBusyKind: 'killAll' | 'restart' | null
  ptyIdToTabId: Map<string, string>
  onRefresh: () => void
  onKillAll: () => void
  onRestartDaemon: () => void
  onNavigate: (tabId: string) => void
  onRequestKill: (pending: PendingSessionKill) => void
}

export function ManageSessionsTable({
  sessions,
  olderHosts,
  hasLoadedOnce,
  listingIncomplete,
  sessionCount,
  degraded,
  isBusy,
  isRefreshing,
  daemonBusyKind,
  ptyIdToTabId,
  onRefresh,
  onKillAll,
  onRestartDaemon,
  onNavigate,
  onRequestKill
}: ManageSessionsTableProps): React.JSX.Element {
  const t = useTranslate()
  const olderHostByVersion = new Map(olderHosts.map((host) => [host.protocolVersion, host]))
  const olderSessions = sessions.filter((s) => olderHostByVersion.has(s.protocolVersion))
  const currentSessions = sessions.filter((s) => !olderHostByVersion.has(s.protocolVersion))
  const renderRow = (session: PtyManagementSession): React.JSX.Element => (
    <ManageSessionsRow
      key={`${session.protocolVersion}:${session.sessionId}`}
      session={session}
      olderHost={olderHostByVersion.get(session.protocolVersion)}
      tabId={ptyIdToTabId.get(session.sessionId) ?? null}
      isBusy={isBusy}
      onNavigate={onNavigate}
      onRequestKill={(target) => onRequestKill({ scope: 'session', session: target })}
    />
  )
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-border/60">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t('auto.components.settings.ManageSessionsSection.a795a9552a', 'Sessions')}
            {hasLoadedOnce && (sessionCount > 0 || !listingIncomplete) ? (
              <span className="ml-1 tabular-nums">
                ({sessionCount}
                {listingIncomplete ? '+' : ''})
              </span>
            ) : null}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => void onRefresh()}
            disabled={isBusy || isRefreshing}
            aria-label={t('auto.components.settings.ManageSessionsSection.b3b1cc5708', 'Refresh')}
            className="text-muted-foreground"
          >
            <RefreshCw className={isRefreshing ? 'animate-spin' : ''} />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={isBusy || sessionCount === 0}
                onClick={onKillAll}
                aria-label={t(
                  'auto.components.settings.ManageSessionsSection.3282db098c',
                  'Kill all sessions'
                )}
                className="text-muted-foreground hover:text-destructive"
              >
                {daemonBusyKind === 'killAll' ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Trash2 />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.components.settings.ManageSessionsSection.3282db098c', 'Kill all sessions')}
            </TooltipContent>
          </Tooltip>
          {degraded ? (
            <Button variant="outline" size="sm" disabled={isBusy} onClick={onRestartDaemon}>
              {daemonBusyKind === 'restart' ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" />
              ) : (
                <RotateCw />
              )}
              {t('auto.components.settings.ManageSessionsSection.5ed15e778c', 'Restart daemon')}
            </Button>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={isBusy}
                  onClick={onRestartDaemon}
                  aria-label={t(
                    'auto.components.settings.ManageSessionsSection.5ed15e778c',
                    'Restart daemon'
                  )}
                  className="text-muted-foreground"
                >
                  {daemonBusyKind === 'restart' ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <RotateCw />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {t('auto.components.settings.ManageSessionsSection.5ed15e778c', 'Restart daemon')}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>

      {!hasLoadedOnce ? (
        <div className="flex items-center justify-center px-3 py-8 text-xs text-muted-foreground">
          {t('auto.components.settings.ManageSessionsSection.39c53d6d74', 'Loading…')}
        </div>
      ) : sessions.length === 0 ? (
        <div className="flex items-center justify-center px-3 py-8 text-xs text-muted-foreground">
          {listingIncomplete
            ? t(
                'auto.components.settings.ManageSessionsSection.c535cbdd09',
                'Couldn’t load sessions.'
              )
            : t('auto.components.settings.ManageSessionsSection.e26a60d9eb', 'No sessions.')}
        </div>
      ) : (
        // Caps at about five and a half rows, like other Settings lists.
        <div className="max-h-[12.75rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain">
          <table className="w-full table-fixed text-xs">
            <colgroup>
              <col className="w-8" />
              <col />
              <col />
              <col className="w-12" />
            </colgroup>
            {olderSessions.length > 0 ? (
              <tbody className="border-b border-border/50 last:border-b-0">
                <tr>
                  <th
                    colSpan={4}
                    scope="rowgroup"
                    className="px-3 py-1.5 text-left font-medium text-muted-foreground"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        {t(
                          'settings.terminal.manageSessions.olderHosts',
                          'On older terminal hosts, kept from before an update'
                        )}
                        <span className="ml-1 tabular-nums">({olderSessions.length})</span>
                      </span>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={isBusy}
                        onClick={() =>
                          onRequestKill({ scope: 'olderHosts', sessions: olderSessions })
                        }
                      >
                        {t(
                          'settings.terminal.manageSessions.stopAllOlderHosts',
                          'Stop all on older hosts'
                        )}
                      </Button>
                    </div>
                  </th>
                </tr>
                {olderSessions.map(renderRow)}
              </tbody>
            ) : null}
            <tbody>
              {olderSessions.length > 0 && currentSessions.length > 0 ? (
                <tr>
                  <th
                    colSpan={4}
                    scope="rowgroup"
                    className="px-3 py-1.5 text-left font-medium text-muted-foreground"
                  >
                    {t(
                      'settings.terminal.manageSessions.currentHost',
                      'On the current terminal host'
                    )}
                    <span className="ml-1 tabular-nums">({currentSessions.length})</span>
                  </th>
                </tr>
              ) : null}
              {currentSessions.map(renderRow)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
