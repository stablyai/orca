import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useShallow } from '@/store/shallow'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { SnoozeWakeTime } from '../snooze/SnoozeWakeTime'
import { canSnooze } from '../snooze/thread-snooze'
import type { SidebarThread } from '../thread-record'
import { OpenThreadMenuItems } from './OpenThreadMenuItems'
import { RowHoverControls } from './RowHoverControls'
import { useThreadRunning } from './use-thread-running'
import { threadCornerMark, type ThreadMark } from './thread-mark'
import { useThreadRowFacts } from './thread-row-facts'
import { threadRowPlaces } from './thread-row-places'
import { ThreadRowControls } from './ThreadRowControls'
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
  namesHomeHosts,
  actions,
  selected,
  revealed,
  view
}: {
  thread: SidebarThread
  archived: boolean
  snoozed: boolean
  namesHomeHosts: boolean
  actions: UnifiedThreadActions
  selected: boolean
  revealed: boolean
  view: UnifiedSidebarView
}): React.JSX.Element {
  const [contextOpen, setContextOpen] = useState(false)
  const [snoozeOpen, setSnoozeOpen] = useState(false)
  const menuOpen = contextOpen || snoozeOpen
  const selectRow = useShallow((state: UnifiedThreads) => {
    const record = state.records.get(listed.paneKey)
    return {
      thread: archived ? state.present(listed) : currentThread(state, listed),
      projection: state.projection,
      recorded: state.threadPanes.has(listed.paneKey),
      hasRecord: record !== undefined,
      pendingClose: Boolean(record?.pendingClose),
      snoozedUntil: record?.snoozedUntil,
      woke: record?.wokeAt !== undefined
    }
  })
  const paneKey = listed.paneKey
  const subscribe = useCallback(
    (notify: () => void) => subscribeThreadRow(paneKey, notify),
    [paneKey]
  )
  const { thread, projection, recorded, hasRecord, pendingClose, snoozedUntil, woke } =
    useAppViewExternalStore(subscribe, () => selectRow(useUnifiedThreads.getState()))
  const running = useThreadRunning(
    recorded && !archived && !pendingClose && !thread.waitingWorkers ? projection : null,
    thread.paneKey
  )
  // It opens through its tab's own host, wherever it is listed.
  const shown = useMemo(() => inWorkspaceOf(thread, listed), [thread, listed])
  const facts = useThreadRowFacts(
    shown,
    archived,
    namesHomeHosts,
    snoozed ? 'snoozed' : woke ? 'woke' : undefined
  )
  const isThread = archived || recorded || thread.saved !== undefined
  // An agent that never reported a status can be deleted, but not marked done.
  const removable = isThread || hasRecord
  const canChangeDone =
    isThread && !pendingClose && (archived || (!running && !thread.waitingWorkers))
  const snoozable = isThread && !pendingClose && canSnooze(thread)
  const quiet = !selected && !menuOpen && !thread.unread
  const receded = quiet && (isSettled(facts.mark) || thread.saved || archived || snoozed)
  const recedingBusy =
    quiet && !archived && (facts.mark === 'working' || facts.mark === 'monitoring')
  const namesProject = archived || snoozed || view.threadGroupBy !== 'repo'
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
  const hasControls = snoozed || canChangeDone || snoozable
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
              {hasControls ? (
                <RowHoverControls time={state} hoverOnly held={snoozeOpen}>
                  <ThreadRowControls
                    thread={thread}
                    title={facts.title}
                    archived={archived}
                    snoozed={snoozed}
                    snoozable={snoozable}
                    canChangeDone={canChangeDone}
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
        {removable || thread.waitingWorkers ? (
          <UnifiedThreadMenu
            thread={thread}
            actions={actions}
            archived={archived}
            canChangeDone={canChangeDone}
            removable={removable}
            snooze={snoozeMenuState(thread, snoozed, snoozable)}
            onOpenChange={setContextOpen}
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
