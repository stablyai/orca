import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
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
import { ThreadMarkGlyph } from './ThreadMarkGlyph'
import { ThreadMarkState } from './ThreadRowState'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import {
  currentThread,
  useUnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

/** One thread in the thread list. */
export function UnifiedThreadRow({
  thread: listed,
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
  const { thread, recorded, pendingClose } = useUnifiedThreads(
    useShallow((state) => ({
      thread: archived ? listed : currentThread(state, listed),
      recorded: state.threadPanes.has(listed.paneKey),
      pendingClose: Boolean(state.records.get(listed.paneKey)?.pendingClose)
    }))
  )
  const running = useAppStoreKeyWhen(
    recorded,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, thread.paneKey),
    false
  )
  const facts = useThreadRowFacts(thread, archived, namesHomeHosts)
  const isThread = archived || recorded || thread.saved !== undefined
  const canChangeDone =
    isThread && !pendingClose && (archived || (!running && !thread.waitingWorkers))
  // Busy, or read with nothing new: only what is news or wants an answer stands out.
  const settled = !facts.mark || facts.mark === 'working' || facts.mark === 'monitoring'
  const namesProject = archived || view.threadGroupBy !== 'repo'
  const status = view.status ? facts.mark : undefined
  const state =
    status === 'done' || status === 'unread' ? null : status ? (
      <ThreadMarkState mark={status} />
    ) : view.timestamp ? (
      <ThreadRowTime at={thread.latestTimestamp} layout="corner" />
    ) : null
  const row = (
    <div
      className={cn(
        'pb-1',
        // Under a heading, the card starts at its icon's left edge; Done has no icon, so the words align.
        archived ? 'pl-0.5' : view.threadGroupBy !== 'none' && 'pl-2.5'
      )}
    >
      <ThreadRowFrame
        layout="detailed"
        label={facts.label}
        selected={selected}
        revealed={revealed}
        onOpen={() => actions.open(thread)}
      >
        <ThreadRowLines
          title={facts.title}
          titleClassName={cn(
            // Colour alone: a change of weight would wrap the title anew. The mix never reads fainter than muted text.
            settled &&
              !selected &&
              'text-[color-mix(in_srgb,var(--foreground)_25%,var(--muted-foreground))]',
            (thread.saved || archived) && 'text-muted-foreground',
            thread.unread && 'text-foreground'
          )}
          {...threadRowPlaces({ ...facts, thread, namesProject, view })}
          marks={<ThreadRowMarks thread={thread} view={view} />}
          corner={
            <span
              className={cn(
                'flex h-5 min-w-0 items-center',
                // As wide as the checkmark that always shows on the other rows where nothing hovers.
                !canChangeDone && '[@media(hover:none)]:pr-5.75'
              )}
            >
              {!archived && thread.unread ? (
                <span aria-hidden className="me-1 shrink-0">
                  <ThreadMarkGlyph mark="unread" />
                </span>
              ) : null}
              {canChangeDone ? (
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
        {isThread || thread.waitingWorkers ? (
          <UnifiedThreadMenu
            thread={thread}
            actions={actions}
            archived={archived}
            canChangeDone={canChangeDone}
            removable={isThread}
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
