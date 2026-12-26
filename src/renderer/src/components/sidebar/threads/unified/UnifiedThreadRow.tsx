import { Archive, Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { isThreadHomeWorktree } from '../../../../../../shared/folder-workspaces/thread-home-worktree'
import type { UnifiedSidebarView } from '../../../../../../shared/settings/unified-sidebar-view'
import { threadAgentStateLabel } from '../../../activity/threads/activity-thread-presentation'
import { CardHostBadge } from '../../workspace-card/host/CardHostBadge'
import type { SidebarThread } from '../thread-record'
import { RowArchiveButton } from './RowArchiveButton'
import { isThreadRunning } from './thread-archive-rule'
import { threadMark, threadStarted } from './thread-mark'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'
import { ThreadReviewMark } from './ThreadReviewMark'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'
import { useHomeHostName } from './use-home-host-name'

/** One thread in the thread list. */
export function UnifiedThreadRow({
  thread,
  archived,
  namesHomeHosts,
  actions,
  selected,
  revealed,
  view
}: {
  thread: SidebarThread
  archived: boolean
  namesHomeHosts: boolean
  actions: UnifiedThreadActions
  selected: boolean
  revealed: boolean
  view: UnifiedSidebarView
}): React.JSX.Element {
  const t = useTranslate()
  const recorded = useUnifiedThreads((state) => state.threadPanes.has(thread.paneKey))
  const running = useAppStoreKeyWhen(
    recorded,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, thread.paneKey),
    false
  )
  const isThread = recorded || thread.saved !== undefined
  const archivable = isThread && !running
  const workspace = isThreadHomeWorktree(thread.worktree)
    ? t('startPage.noProject', 'No project')
    : thread.worktree.displayName?.trim() || thread.worktree.branch?.trim()
  const host = useHomeHostName(thread.worktree, namesHomeHosts)
  const project = thread.repo?.displayName
  const title = thread.paneTitle.trim() || workspace || t('threads.untitled', 'New thread')
  const agent = thread.plainTerminal
    ? t('threads.terminal', 'Terminal')
    : formatAgentTypeLabel(thread.agentType)
  const mark = threadMark(thread)
  const status = archived
    ? t('threads.archived', 'Archived')
    : thread.saved
      ? t('threads.closed', 'Closed')
      : threadStarted(thread)
        ? threadAgentStateLabel(thread, t)
        : t('threads.open', 'Open')
  const time = view.timestamp ? (
    <ThreadRowTime at={thread.latestTimestamp} layout="compact" />
  ) : null
  const fullPlace = [project, workspace, host].filter(Boolean).join(' · ')
  const shownProject = view.projectName && project
  // A project's own checkout goes by the project's name.
  const ownCheckout = Boolean(
    shownProject && (thread.worktree.isMainWorktree || workspace === project)
  )
  const place = [shownProject, view.workspaceName && !ownCheckout && workspace]
    .filter(Boolean)
    .join(' · ')
  // Archived rows from every project share one group, so each says where it was.
  const detailed = view.threadRows === 'detailed' || archived
  const row = (
    <ThreadRowFrame
      label={[title, agent, fullPlace, status].filter(Boolean).join(', ')}
      title={[title, fullPlace].filter(Boolean).join('\n')}
      selected={selected}
      revealed={revealed}
      onOpen={() => actions.open(thread)}
      state={
        view.status ? (
          archived ? (
            <Archive className="size-3" />
          ) : mark ? (
            <ThreadMarkGlyph mark={mark} />
          ) : null
        ) : undefined
      }
      mark={
        view.threadGroupBy === 'none' && !detailed ? (
          thread.repo ? (
            <RepoMark repo={thread.repo} />
          ) : null
        ) : undefined
      }
      agent={
        view.agentIcon ? (
          thread.plainTerminal ? (
            <Terminal className="size-3.5" />
          ) : (
            <AgentTypeIcon agentType={thread.agentType} size={14} />
          )
        ) : undefined
      }
    >
      <div className="flex h-6.5 items-center gap-1.5">
        <span
          aria-hidden
          className={cn(
            'min-w-0 flex-1 truncate text-[13px] leading-tight',
            thread.unread
              ? 'font-semibold text-foreground'
              : thread.saved || archived
                ? 'font-normal text-muted-foreground'
                : 'font-normal text-foreground'
          )}
        >
          {title}
        </span>
        {view.reviews && thread.repo && thread.worktree.branch ? (
          <ThreadReviewMark worktree={thread.worktree} repo={thread.repo} />
        ) : null}
        <span className="pointer-events-auto flex shrink-0">
          {archivable || archived ? (
            <RowArchiveButton
              archived={archived}
              onArchive={() =>
                archived ? actions.restore(thread.paneKey) : actions.archive(thread.paneKey)
              }
              time={time}
            />
          ) : (
            time
          )}
        </span>
      </div>
      {detailed && place ? (
        <div
          aria-hidden
          className="-mt-0.5 flex items-center gap-1.5 pb-1.5 text-[11px] leading-4 text-muted-foreground"
        >
          <span className="min-w-0 flex-1 truncate">{place}</span>
          {host ? (
            <CardHostBadge card={{ worktree: thread.worktree, repo: undefined }} label={host} />
          ) : null}
        </div>
      ) : null}
    </ThreadRowFrame>
  )
  return isThread ? (
    <UnifiedThreadMenu
      thread={thread}
      actions={actions}
      archived={archived}
      archivable={archivable}
    >
      <div className="pb-0.5">{row}</div>
    </UnifiedThreadMenu>
  ) : (
    <div className="pb-0.5">{row}</div>
  )
}
