import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo, useState } from 'react'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { SnoozeWakeTime } from '../snooze/SnoozeWakeTime'
import type { SidebarThread } from '../thread-record'
import { OpenThreadMenuItems } from './OpenThreadMenuItems'
import {
  isSidebarThreadPinned,
  toggleSidebarThreadPin,
  usePinnedThreadKeys
} from './pinned-threads'
import { RowHoverControls } from './RowHoverControls'
import { useThreadChatNaming } from './use-thread-chat-naming'
import { useThreadRunning } from './use-thread-running'
import { placeholderTabId } from './thread-archive-rule'
import { threadCornerMark, type ThreadMark } from './thread-mark'
import { useThreadRowFacts } from './thread-row-facts'
import { threadRowPlaces } from './thread-row-places'
import { ThreadRowControls } from './ThreadRowControls'
import { ThreadRowFrame } from './ThreadRowFrame'
import { ThreadRowLines } from './ThreadRowLines'
import { ThreadHoverCard } from './ThreadHoverCard'
import type { ThreadWslMark } from './ThreadWslMarks'
import { ThreadRowMarks } from './ThreadRowMarks'
import { ThreadMarkState } from './ThreadRowState'
import { ThreadMarkSwap } from './ThreadMarkSwap'
import { ThreadRowTime } from './ThreadRowTime'
import { UnifiedThreadMenu } from './UnifiedThreadMenu'
import {
  currentThread,
  getUnifiedThreadRecords,
  inWorkspaceOf,
  subscribeThreadRow,
  useUnifiedThreads,
  type UnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

/** Busy, or read with nothing new: only what is news or wants an answer stands out. */
const isSettled = (mark: ThreadMark | undefined): boolean =>
  !mark || mark === 'working' || mark === 'monitoring' || mark === 'interrupted'

function rowMark(
  thread: SidebarThread,
  mark: ThreadMark | undefined,
  showsStatus: boolean
): ThreadMark | undefined {
  if (!showsStatus) {
    return thread.unread ? 'unread' : undefined
  }
  return mark === 'woke' ? mark : threadCornerMark(thread, mark)
}

function snoozeMenuState(thread: SidebarThread, snoozed: boolean, snoozable: boolean) {
  if (thread.plainTerminal) {
    return undefined
  }
  return snoozed ? 'snoozed' : snoozable ? 'available' : 'unavailable'
}

/** One thread in the thread list. */
export function UnifiedThreadRow({
  thread: listed,
  archived,
  snoozed,
  pinned = false,
  namesHomeHosts,
  actions,
  selected,
  revealed,
  wslMark = null,
  view
}: {
  thread: SidebarThread
  archived: boolean
  snoozed: boolean
  pinned?: boolean
  namesHomeHosts: boolean
  actions: UnifiedThreadActions
  selected: boolean
  revealed: boolean
  wslMark?: ThreadWslMark | null
  view: UnifiedSidebarView
}): React.JSX.Element {
  const t = useTranslate()
  const pinnedKeys = usePinnedThreadKeys()
  const [contextOpen, setContextOpen] = useState(false)
  const [snoozeOpen, setSnoozeOpen] = useState(false)
  const menuOpen = contextOpen || snoozeOpen
  const selectRow = useShallow((state: UnifiedThreads) => {
    const record = state.records.get(listed.paneKey)
    return {
      thread: archived ? state.present(listed) : currentThread(state, listed),
      projection: state.projection,
      pane: state.threadPanes.get(listed.paneKey),
      unbound: !!placeholderTabId(listed.paneKey) || (record?.tabOnly && !record.boundPane),
      snoozedUntil: record?.snoozedUntil,
      woke: record?.wokeAt !== undefined
    }
  })
  const paneKey = listed.paneKey
  const subscribe = useCallback(
    (notify: () => void) => subscribeThreadRow(paneKey, notify),
    [paneKey]
  )
  const { thread, projection, pane, unbound, snoozedUntil, woke } = useAppViewExternalStore(
    subscribe,
    () => selectRow(useUnifiedThreads.getState())
  )
  const running = useThreadRunning(
    pane === 'open' && !archived ? projection : null,
    paneKey,
    thread.worktree.id
  )
  // It opens through its tab's own host, wherever it is listed.
  const shown = useMemo(() => inWorkspaceOf(thread, listed), [thread, listed])
  const facts = useThreadRowFacts(
    shown,
    archived,
    namesHomeHosts,
    snoozed ? 'snoozed' : woke ? 'woke' : undefined,
    useThreadChatNaming(thread)
  )
  const isThread = archived || pane !== undefined || thread.saved !== undefined
  const hasMenu = isThread || !!thread.waitingWorkers
  const closing = pane === 'closing' || !!thread.saved?.pendingClose
  const busy = !archived && (running || pane === 'waiting' || !!thread.waitingWorkers)
  const snoozable = isThread && !closing && !thread.plainTerminal && !unbound
  const quiet = !selected && !menuOpen && !thread.unread
  const receded = quiet && (isSettled(facts.mark) || archived || snoozed)
  const recedingBusy =
    quiet && !archived && (facts.mark === 'working' || facts.mark === 'monitoring')
  const namesProject = archived || snoozed || pinned || view.threadGroupBy !== 'repo'
  const mark = archived || snoozed ? undefined : rowMark(thread, facts.mark, view.status)
  // Without statuses, unread is the only mark, and it does not stand in for the time.
  const state = (
    <ThreadMarkSwap mark={mark}>
      {snoozed && snoozedUntil !== undefined ? (
        <SnoozeWakeTime until={snoozedUntil} />
      ) : view.timestamp && !(mark && view.status) ? (
        <ThreadRowTime at={thread.latestTimestamp} layout="corner" />
      ) : null}
      {mark ? <ThreadMarkState mark={mark} /> : null}
    </ThreadMarkSwap>
  )
  const isPinned = pinned || isSidebarThreadPinned(thread, pinnedKeys, getUnifiedThreadRecords())
  const waitingWorkers = !archived && !snoozed ? (thread.waitingWorkers ?? []) : []
  const waitingPill =
    waitingWorkers.length > 0 ? (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          actions.open(waitingWorkers[0])
        }}
        className="pointer-events-auto relative z-10 inline-flex h-4.5 max-w-full items-center gap-1 rounded-full bg-status-warning-background px-1.5 text-[11px] leading-none font-medium text-status-warning-text hover:bg-status-warning/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
      >
        <span className="truncate">
          {waitingWorkers.length === 1
            ? t('threads.workerWaiting', 'Worker waiting · {{name}}', {
                name: waitingWorkers[0].paneTitle || waitingWorkers[0].tab.title
              })
            : t('threads.workersWaiting', '{{count}} workers waiting', {
                count: waitingWorkers.length,
                defaultValue_one: '{{count}} worker waiting'
              })}
        </span>
      </button>
    ) : undefined
  const row = (
    <div
      className={cn(
        'pb-1',
        // Under a heading, the card starts at its icon's left edge; Snoozed and Done have none, so the words align.
        archived || snoozed ? 'pl-0.5' : view.threadGroupBy !== 'none' && 'pl-2.5'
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
          title={facts.forked ? <ForkMarkedName name={facts.title} /> : facts.title}
          titleClassName={cn(
            // Colour alone: a change of weight would wrap the title anew; hover and focus match selection.
            receded && (recedingBusy ? 'text-foreground/85' : 'text-foreground/65'),
            receded &&
              'can-hover:group-hover/compact-agent-row:text-foreground group-has-[:focus-visible]/compact-agent-row:text-foreground group-data-[state=open]/thread-hover:text-foreground'
          )}
          {...threadRowPlaces({ ...facts, thread: shown, namesProject, view })}
          marks={<ThreadRowMarks thread={shown} wslMark={wslMark} view={view} />}
          extra={waitingPill}
          corner={
            <span className="flex h-5 min-w-0 items-center">
              {hasMenu && !closing ? (
                <RowHoverControls time={state} hoverOnly held={snoozeOpen}>
                  <ThreadRowControls
                    thread={thread}
                    title={facts.title}
                    archived={archived}
                    snoozed={snoozed}
                    snoozable={snoozable}
                    pinned={isPinned}
                    onTogglePin={() => toggleSidebarThreadPin(thread, getUnifiedThreadRecords())}
                    running={busy}
                    woke={mark === 'woke'}
                    actions={actions}
                    snoozeOpen={snoozeOpen}
                    onSnoozeOpenChange={setSnoozeOpen}
                  />
                </RowHoverControls>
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
            snooze={snoozeMenuState(thread, snoozed, snoozable)}
            onOpenChange={setContextOpen}
            openThreadItems={thread.saved ? undefined : <OpenThreadMenuItems thread={thread} />}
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
