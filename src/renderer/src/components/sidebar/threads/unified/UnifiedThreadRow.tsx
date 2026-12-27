import { RepoMark } from '@/components/repo/RepoMark'
import { cn } from '@/lib/class-names'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { RowArchiveButton } from './RowArchiveButton'
import { isThreadRunning } from './thread-archive-rule'
import { useThreadRowFacts } from './thread-row-facts'
import { threadRowPlaces } from './thread-row-places'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadRowLines } from './ThreadRowLines'
import { ThreadRowMarks } from './ThreadRowMarks'
import { ThreadMarkState } from './ThreadRowState'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'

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
  const recorded = useUnifiedThreads((state) => state.threadPanes.has(thread.paneKey))
  const running = useAppStoreKeyWhen(
    recorded,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, thread.paneKey),
    false
  )
  const facts = useThreadRowFacts(thread, archived, namesHomeHosts)
  const isThread = recorded || thread.saved !== undefined
  const archivable = isThread && !running
  const detailed = view.threadRows === 'detailed'
  // Busy, or read with nothing new: only what is news or wants an answer stands out.
  const settled =
    detailed && (!facts.mark || facts.mark === 'working' || facts.mark === 'monitoring')
  const namesProject = archived || view.threadGroupBy === 'none'
  const state =
    view.status && facts.mark ? (
      <ThreadMarkState mark={facts.mark} worded={detailed} />
    ) : view.timestamp ? (
      <ThreadRowTime at={thread.latestTimestamp} layout={detailed ? 'corner' : 'compact'} />
    ) : null
  const row = (
    <div className={detailed ? 'pb-1' : 'pb-0.5'}>
      <ThreadRowFrame
        layout={detailed ? 'detailed' : 'compact'}
        label={facts.label}
        title={facts.tooltip}
        selected={selected}
        revealed={revealed}
        onOpen={() => actions.open(thread)}
        lead={
          detailed ? undefined : namesProject && thread.repo ? (
            <RepoMark repo={thread.repo} />
          ) : null
        }
      >
        <ThreadRowLines
          detailed={detailed}
          title={facts.title}
          titleClassName={cn(
            // The weight stays when it opens, so its title never wraps anew; the mix never reads fainter than muted text.
            settled && 'font-normal',
            settled &&
              !selected &&
              'text-[color-mix(in_srgb,var(--foreground),var(--muted-foreground))]',
            (thread.saved || archived) && 'font-normal text-muted-foreground',
            thread.unread && 'font-semibold text-foreground'
          )}
          {...(detailed ? threadRowPlaces({ ...facts, thread, view }) : null)}
          marks={<ThreadRowMarks thread={thread} view={view} />}
          corner={
            <span
              className={cn(
                'flex h-5 min-w-0 items-center',
                // Keeps the agents of one-line rows in a column.
                !detailed && 'min-w-6 justify-end',
                // As wide as the Archive that always shows on the other rows where nothing hovers.
                !(archivable || archived) && '[@media(hover:none)]:pr-5.75'
              )}
            >
              {archivable || archived ? (
                <RowArchiveButton
                  archived={archived}
                  onArchive={() =>
                    archived ? actions.restore(thread.paneKey) : actions.archive(thread.paneKey)
                  }
                  time={state}
                  besideTime
                />
              ) : (
                state
              )}
            </span>
          }
        />
      </ThreadRowFrame>
    </div>
  )
  return isThread ? (
    <UnifiedThreadMenu
      thread={thread}
      actions={actions}
      archived={archived}
      archivable={archivable}
    >
      {row}
    </UnifiedThreadMenu>
  ) : (
    row
  )
}
