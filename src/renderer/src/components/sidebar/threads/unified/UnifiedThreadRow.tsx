import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { OpenThreadMenuItems } from './OpenThreadMenuItems'
import { RowDoneButton } from './RowDoneButton'
import { useThreadRunning } from './use-thread-running'
import { threadCornerMark } from './thread-mark'
import { useThreadRowFacts } from './thread-row-facts'
import { threadRowPlaces } from './thread-row-places'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadRowLines } from './ThreadRowLines'
import { ThreadHoverCard } from './ThreadHoverCard'
import { ThreadRowMarks } from './ThreadRowMarks'
import { ThreadMarkState } from './ThreadRowState'
import { ThreadMarkSwap } from './ThreadMarkSwap'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import {
  currentThread,
  inWorkspaceOf,
  subscribeThreadRow,
  useUnifiedThreads,
  type UnifiedThreads,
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
  const selectRow = useShallow((state: UnifiedThreads) => ({
    thread: archived ? state.present(listed) : currentThread(state, listed),
    projection: state.projection,
    pane: state.threadPanes.get(listed.paneKey)
  }))
  const paneKey = listed.paneKey
  const subscribe = useCallback(
    (notify: () => void) => subscribeThreadRow(paneKey, notify),
    [paneKey]
  )
  const { thread, projection, pane } = useAppViewExternalStore(subscribe, () =>
    selectRow(useUnifiedThreads.getState())
  )
  const running = useThreadRunning(
    pane === 'open' && !archived ? projection : null,
    paneKey,
    thread.worktree.id
  )
  // It opens through its tab's own host, wherever it is listed.
  const shown = useMemo(() => inWorkspaceOf(thread, listed), [thread, listed])
  const facts = useThreadRowFacts(shown, archived, namesHomeHosts)
  const isThread = archived || pane !== undefined || thread.saved !== undefined
  const hasMenu = isThread || !!thread.waitingWorkers
  const closing = pane === 'closing' || !!thread.saved?.pendingClose
  const busy = !archived && (running || pane === 'waiting' || !!thread.waitingWorkers)
  // Busy, or read with nothing new: only what is news or wants an answer stands out.
  const settled =
    !facts.mark ||
    facts.mark === 'working' ||
    facts.mark === 'monitoring' ||
    facts.mark === 'interrupted'
  const receded = !selected && !menuOpen && !thread.unread && (settled || thread.saved || archived)
  const recedingBusy =
    !selected &&
    !menuOpen &&
    !archived &&
    !thread.unread &&
    (facts.mark === 'working' || facts.mark === 'monitoring')
  const namesProject = archived || view.threadGroupBy !== 'repo'
  const news = thread.unread ? 'unread' : undefined
  const mark = archived ? undefined : view.status ? threadCornerMark(thread, facts.mark) : news
  // Without statuses, unread is the only mark, and it does not stand in for the time.
  const state = (
    <ThreadMarkSwap mark={mark}>
      {view.timestamp && !(mark && view.status) ? (
        <ThreadRowTime at={thread.latestTimestamp} layout="corner" />
      ) : null}
      {mark ? <ThreadMarkState mark={mark} /> : null}
    </ThreadMarkSwap>
  )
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
        dimmed={recedingBusy}
        lit={menuOpen}
        onOpen={() => actions.open(thread)}
      >
        <ThreadRowLines
          title={facts.title}
          titleClassName={cn(
            // Colour alone: a change of weight would wrap the title anew; hover and focus match selection.
            receded &&
              'text-foreground/85 can-hover:group-hover/compact-agent-row:text-foreground group-has-[:focus-visible]/compact-agent-row:text-foreground group-data-[state=open]/thread-hover:text-foreground'
          )}
          {...threadRowPlaces({ ...facts, thread: shown, namesProject, view })}
          marks={<ThreadRowMarks thread={shown} view={view} />}
          corner={
            <span className="flex h-5 min-w-0 items-center">
              {hasMenu && !closing ? (
                <RowDoneButton
                  archived={archived}
                  running={busy}
                  onArchive={() =>
                    archived ? actions.restore(thread.paneKey) : actions.archive(thread.paneKey)
                  }
                  time={state}
                  hoverOnly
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
    <ThreadHoverCard thread={shown} facts={facts} suppressed={menuOpen}>
      {/* Around the menu, so a right-click in the card does not open the row's. */}
      <div data-thread-hover-trigger="" className="group/thread-hover">
        {hasMenu ? (
          <UnifiedThreadMenu
            thread={thread}
            actions={actions}
            archived={archived}
            doneDisabled={closing ? 'closing' : busy ? 'running' : undefined}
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
