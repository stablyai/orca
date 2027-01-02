import type {
  PtyManagementOlderHost,
  PtyManagementSession
} from '../../../../../../preload/api/terminal/pty-management-api'
import { X } from 'lucide-react'
import { Button } from '../../../ui/button'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'

type ManageSessionsRowProps = {
  session: PtyManagementSession
  olderHost: PtyManagementOlderHost | undefined
  tabId: string | null
  isBusy: boolean
  onNavigate: (tabId: string) => void
  onRequestKill: (session: PtyManagementSession) => void
}

export function ManageSessionsRow({
  session,
  olderHost,
  tabId,
  isBusy,
  onNavigate,
  onRequestKill
}: ManageSessionsRowProps): React.JSX.Element {
  const t = useTranslate()
  const dotClass = session.isAlive ? 'bg-emerald-500' : 'bg-muted-foreground/40'
  // Hosts report no per-terminal start time; the host's own start bounds its terminals' age.
  const hostUptimeMs = olderHost?.uptimeMs ?? null
  const workspace = formatWorkspace(session)
  return (
    <tr
      className={`border-t border-border/50 first:border-t-0 ${
        tabId !== null ? 'cursor-pointer hover:bg-accent/60' : ''
      }`}
      onClick={tabId !== null ? () => onNavigate(tabId) : undefined}
    >
      <td className="w-8 px-3 py-1.5">
        <span
          className={`block size-1.5 rounded-full ${dotClass}`}
          aria-label={formatState(session)}
          title={formatState(session)}
        />
      </td>
      <td className="px-3 py-1.5">
        {tabId !== null ? (
          // Its click reaches the row, which opens the terminal.
          <button
            type="button"
            className="block max-w-full rounded-sm text-left font-mono font-medium outline-offset-1"
            title={workspace}
            aria-label={t(
              'auto.components.settings.ManageSessionsSection.2896a50f50',
              'Go to terminal {{value0}}',
              { value0: workspace }
            )}
          >
            <span className="block truncate">{workspace}</span>
          </button>
        ) : (
          <span className="block truncate font-mono font-medium" title={workspace}>
            {workspace}
          </span>
        )}
        {hostUptimeMs !== null ? (
          <span className="block truncate text-[11px] text-muted-foreground">
            {t('settings.terminal.manageSessions.hostStarted', 'Host started {{when}}', {
              when: formatUiRelativeTime(-hostUptimeMs)
            })}
          </span>
        ) : null}
      </td>
      <td
        className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground"
        title={session.sessionId}
      >
        <span className="block truncate">{session.sessionId}</span>
      </td>
      <td className="w-12 px-3 py-1.5 text-right">
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={(e) => {
            e.stopPropagation()
            onRequestKill(session)
          }}
          disabled={isBusy}
          aria-label={t(
            'auto.components.settings.ManageSessionsSection.33c2a1e1b4',
            'Kill session {{value0}}',
            { value0: session.sessionId }
          )}
          className="text-muted-foreground hover:text-destructive"
        >
          <X />
        </Button>
      </td>
    </tr>
  )
}

function shortCwd(cwd: string): string {
  if (!cwd) {
    return 'unknown'
  }
  const separator = cwd.includes('\\') ? '\\' : '/'
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts.length > 2 ? parts.slice(-2).join(separator) : cwd
}

function formatWorkspace(session: { cwd: string | null; sessionId: string }): string {
  if (session.cwd) {
    return shortCwd(session.cwd)
  }
  const sep = session.sessionId.lastIndexOf('@@')
  if (sep !== -1) {
    const worktreeId = session.sessionId.slice(0, sep)
    return shortCwd(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? worktreeId)
  }
  return 'unknown'
}

function formatState(session: PtyManagementSession): string {
  if (!session.isAlive) {
    return 'exited'
  }
  if (session.shellState === 'ready') {
    return 'running'
  }
  if (session.shellState === 'pending') {
    return 'starting'
  }
  return session.state
}
