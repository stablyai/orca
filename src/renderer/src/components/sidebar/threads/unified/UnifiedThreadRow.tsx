import { useState } from 'react'
import { RepoMark } from '@/components/repo/RepoMark'
import { cn } from '@/lib/class-names'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { OpenThreadMenuItems } from './OpenThreadMenuItems'
import { RowDoneButton } from './RowDoneButton'
import { isThreadRunning } from './thread-archive-rule'
import { useThreadRowFacts } from './thread-row-facts'
import { threadRowPlaces } from './thread-row-places'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadRowLines } from './ThreadRowLines'
import { ThreadHoverCard } from './ThreadHoverCard'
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
  const [menuOpen, setMenuOpen] = useState(false)
  const recorded = useUnifiedThreads((state) => state.threadPanes.has(thread.paneKey))
  const running = useAppStoreKeyWhen(
    recorded,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, thread.paneKey),
    false
  )
  const facts = useThreadRowFacts(thread, archived, namesHomeHosts)
  const isThread = archived || recorded || thread.saved !== undefined
  const archivable = isThread && !running
  const detailed = view.threadRows === 'detailed'
  // Busy, or read with nothing new: only what is news or wants an answer stands out.
  const settled = !facts.mark || facts.mark === 'working' || facts.mark === 'monitoring'
  const namesProject = archived || view.threadGroupBy === 'none'
  const state =
    view.status && facts.mark ? (
      <ThreadMarkState mark={facts.mark} worded={detailed} />
    ) : view.timestamp ? (
      <ThreadRowTime at={thread.latestTimestamp} layout={detailed ? 'corner' : 'compact'} />
    ) : null
  const row = (
    <div
      className={cn(
        detailed ? 'pb-1' : 'pb-0.5',
        // Under a heading, the card starts at its icon's left edge.
        detailed && view.threadGroupBy !== 'none' && 'pl-2.5'
      )}
    >
      <ThreadRowFrame
        layout={detailed ? 'detailed' : 'compact'}
        label={facts.label}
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
            // Colour alone: a change of weight would wrap the title anew. The mix never reads fainter than muted text.
            settled &&
              !selected &&
              'text-[color-mix(in_srgb,var(--foreground)_25%,var(--muted-foreground))]',
            (thread.saved || archived) && 'text-muted-foreground',
            thread.unread && 'text-foreground'
          )}
          {...(detailed ? threadRowPlaces({ ...facts, thread, namesProject, view }) : null)}
          marks={<ThreadRowMarks thread={thread} view={view} />}
          corner={
            <span
              className={cn(
                'flex h-5 min-w-0 items-center',
                // Keeps the agents of one-line rows in a column.
                !detailed && 'min-w-6 justify-end',
                // As wide as the checkmark that always shows on the other rows where nothing hovers.
                !(archivable || archived) && '[@media(hover:none)]:pr-5.75'
              )}
            >
              {archivable || archived ? (
                <RowDoneButton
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
  return (
    <ThreadHoverCard thread={thread} facts={facts} suppressed={menuOpen}>
      {/* Around the menu, so a right-click in the card does not open the row's. */}
      <div>
        {isThread ? (
          <UnifiedThreadMenu
            thread={thread}
            actions={actions}
            archived={archived}
            archivable={archivable}
            onOpenChange={setMenuOpen}
            openThreadItems={
              thread.saved
                ? undefined
                : (close) => <OpenThreadMenuItems thread={thread} onClose={close} />
            }
          >
            {row}
          </UnifiedThreadMenu>
        ) : (
          row
        )}
      </div>
    </ThreadHoverCard>
  )
}
