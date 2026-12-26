import { useTranslate } from '@/i18n/use-translate'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { workerDockClearable } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { workerDockRowTitle, type WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockExpandedDetail } from './worker-dock-open'
import { WorkerDockGroupedRows } from './WorkerDockGroupedRows'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { cn } from '@/lib/class-names'
import {
  workerDockChip,
  workerDockChipMark,
  workerDockSummary,
  type SummaryIdentity
} from './worker-dock-summary'
import {
  workerDockEmptyCopy,
  workerDockRegionLabel,
  workerDockSpokenTitle
} from './worker-dock-labels'
import { workerDockGlyph } from './worker-dock-card-order'
import {
  useWorkerDockGroupedOrder,
  workerDockClearNamesWorkers,
  workerDockStopAllScope,
  useWorkerDockTop,
  type WorkerDockIdentity
} from './worker-dock-groups'
import { useWorkerDockFooterFocus } from './use-worker-dock-footer-focus'
import {
  moveWorkerDockListFocus,
  workerDockScrollAnchorAt,
  workerDockScrollFade,
  type WorkerDockScrollAnchor
} from './worker-dock-scroll-anchor'
import { WorkerDockHeadActions } from './WorkerDockHeadActions'
import { useWorkerDockCardFocus } from './use-worker-dock-card-focus'
import { useWorkerDockViewportReads } from './use-worker-dock-viewport-reads'
import { useWorkerDockCardBudget } from './use-worker-dock-card-budget'
import { useWorkerDockListWindow } from './use-worker-dock-list-window'
import { useWorkerDockDetailReads } from './use-worker-dock-detail-reads'
import { revealWorkerDockRow, useWorkerDockOpenState } from './use-worker-dock-open-state'
import {
  WORKER_DOCK_FLOAT_CLASS,
  WORKER_DOCK_SURFACE_CLASS,
  WorkerDockPill,
  useWorkerDockJumpLift,
  useWorkerDockOutsidePress
} from './WorkerDockPill'
import { useWorkerDockHoverIntent, useWorkerDockPresence } from './use-worker-dock-popover'
import { useWorkerChipPlacement } from './worker-chip-slot'
import type { WorkerDockElsewhereEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { useWorkerDockElsewhere, workerDockElsewhereChip } from './WorkerDockElsewhereRows'

type Identity = WorkerDockIdentity

/** The chat's open workers as one floating pill over the end of the transcript; hovering or pressing
 *  it opens a panel of every worker above it, while the pill stays put. Nothing is drawn behind
 *  either, so the chat stays readable. */
export function WorkerDockRoster(props: {
  identities: readonly Identity[]
  countIdentities?: readonly SummaryIdentity[]
  holdingStructure?: boolean
  heldStop?: WorkerDockRowView['workflow']
  heldTitle?: string
  rows: ReadonlyMap<string, WorkerDockRowView>
  visible: boolean
  /** Some running work is not listed: with no rows the pill still shows, so Stop all stays reachable. */
  incomplete?: boolean
  /** The worker read failed, so the rows (if any) cannot be trusted to be the whole roster. */
  unavailable?: boolean
  stopAll?: { pending: boolean; onStop: () => void }
  expanded: boolean
  onExpandedChange: (value: boolean) => void
  pending: ReadonlySet<string>
  expandedDetail?: WorkerDockExpandedDetail | null
  onOpen: (row: WorkerDockRowView, opener: HTMLElement, agentId?: string) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onClearAll: () => void
  loadWindow?: (anchor: string) => Promise<void>
  /** Work running in chats this chat handed work to: read-only rows after its own workers. */
  elsewhere?: readonly WorkerDockElsewhereEntry[]
  onOpenElsewhere?: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}) {
  const t = useTranslate()
  const onAction = useLatestHandler(props.onAction)
  const onOpenElsewhere = useLatestHandler((entry: WorkerDockElsewhereEntry, opener: HTMLElement) =>
    props.onOpenElsewhere?.(entry, opener)
  )
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLButtonElement>(null)
  const chipBox = useRef<HTMLDivElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const anchor = useRef<WorkerDockScrollAnchor | null>(null)
  const {
    sorted,
    items,
    holding,
    setHeld,
    isCommand,
    counts: itemCounts
  } = useWorkerDockGroupedOrder(props.identities, props.rows)
  const [focused, setFocused] = useState<string | null>(null)
  const { opened, openedByUser } = useWorkerDockOpenState()
  const clearing = props.identities.some(
    (row) => workerDockClearable(row) && props.pending.has(row.id)
  )
  const clearable = props.identities.filter(workerDockClearable).length
  const summary = workerDockSummary(props.countIdentities ?? props.identities, props.rows, t)
  const { mixed, count } = summary
  // With no rows, the pill says only what is known: the provider reports work it does not list,
  // or the worker read failed (which claims nothing about whether anything runs).
  const unlisted = items.length === 0 && Boolean(props.incomplete)
  const unread = items.length === 0 && !unlisted && Boolean(props.unavailable)
  const ownShown = items.length > 0 || unlisted || unread
  const elsewhere = useWorkerDockElsewhere(props.elsewhere)
  // Every shown Other chats row counts, openable or not; only openable ones take focus.
  const shown = ownShown || elsewhere.lines > 0
  const mounted = useWorkerDockPresence(props.expanded)
  const { listItems, rowWindow } = useWorkerDockListWindow({
    items,
    elsewhere: elsewhere.order,
    focused,
    viewport,
    visible: props.visible,
    mounted
  })
  const listRows = listItems.length
  const { drawsEveryRow: small, virtualizer: virtual, drawn: visibleItems } = rowWindow
  const [fade, setFade] = useState<string | undefined>(undefined)
  const refade = useLatestHandler(() =>
    setFade(viewport.current ? workerDockScrollFade(viewport.current) : undefined)
  )
  const placement = useWorkerChipPlacement()
  const budget = useWorkerDockCardBudget({
    root,
    chip: chipBox,
    card,
    list: viewport,
    // Until it has faded out: Jump to latest stays lifted (or set aside) while the panel covers it.
    open: shown && mounted,
    rows: listRows,
    placement
  })
  // Re-read after the list's size changes (rows also change height in place); scrolling re-reads
  // it from onScroll.
  const { expanded, rows, expandedDetail } = props
  useLayoutEffect(
    () => refade(),
    [refade, expanded, listRows, budget, rows, rowWindow.totalSize, expandedDetail, openedByUser]
  )
  // The leaving rows keep their order until they are gone.
  if (holding && !mounted) {
    setHeld(null)
  }
  const close = useLatestHandler((refocus: boolean) => {
    props.onExpandedChange(false)
    if (refocus) {
      pill.current?.focus()
    }
  })
  useWorkerDockOutsidePress(root, props.expanded, () => close(false))
  useWorkerDockJumpLift({ root, chip: chipBox, stack, shown, open: mounted, placement })
  const loadWindow = useWorkerDockDetailReads(props.identities, props.loadWindow)
  const { top, topRow } = useWorkerDockTop(props.identities, props.rows, loadWindow)
  const { loadVisibleWindow, navIds } = useWorkerDockViewportReads({
    viewport,
    anchor,
    expanded: props.expanded,
    items,
    listItems,
    trailing: elsewhere.ids,
    rows: props.rows,
    drawn: visibleItems,
    small,
    virtual,
    loadWindow
  })
  const hold = () => setHeld((previous) => previous ?? sorted)
  const release = () => {
    if (!root.current?.contains(document.activeElement) && !root.current?.matches(':hover')) {
      setHeld(null)
    }
  }
  const drawnActions = `${shown}:${props.expanded}:${Boolean(props.stopAll)}:${clearable >= 2}`
  useWorkerDockFooterFocus(root, pill, shown, drawnActions)
  const { focusRow, rememberFocus, forgetFocus } = useWorkerDockCardFocus({
    items,
    listItems,
    trailing: elsewhere.ids,
    rows: props.rows,
    loadRow: loadWindow,
    small,
    virtual,
    viewport,
    pill,
    hold
  })
  const hover = useWorkerDockHoverIntent({
    root,
    shown,
    placement,
    expanded: props.expanded,
    onOpen: () => {
      // A delayed open that outlived the dock's content has nothing to open.
      if (!shown) {
        return
      }
      // The pointer is on the dock as the list opens, so its order holds from the start.
      setHeld(sorted)
      props.onExpandedChange(true)
    },
    onClose: () => close(false),
    onEnter: () => props.expanded && hold(),
    onLeave: release
  })
  const onOpen = useLatestHandler(
    (row: WorkerDockRowView, opener: HTMLElement, agentId?: string) => {
      // An agent opens in this pane's sheet, and closing it returns to the list; a worker leaves the pane.
      if (agentId !== undefined || row.kind === 'agent') {
        hover.pin()
      }
      props.onOpen(row, opener, agentId)
    }
  )
  if (!shown) {
    return null
  }
  const run = props.holdingStructure ? props.heldStop : topRow?.workflow
  const stopped = summary.endedOnly && run?.state === 'stopped' ? run : undefined
  const latest = topRow ? workerDockSpokenTitle(topRow.kind, workerDockRowTitle(topRow)) : count
  const own = workerDockChip(t, {
    summary,
    stopped,
    rows: itemCounts,
    empty: top ? null : workerDockEmptyCopy(t, unlisted).title
  })
  const chip = workerDockElsewhereChip(t, own, ownShown, elsewhere.running)
  const announced = stopped ? own.spoken : summary.announced
  const named = chip.named
  // The panel lists delegated chats' workers among its rows too.
  const workers = named.workers + elsewhere.lines
  const listHeight = small ? 'auto' : rowWindow.totalSize
  const bulk = clearable >= 2 || Boolean(props.stopAll)
  return (
    <div
      ref={root}
      data-native-chat-background-tasks="true"
      data-worker-dock-float=""
      className={WORKER_DOCK_FLOAT_CLASS}
      onPointerEnter={hover.enter}
      onPointerLeave={hover.leave}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && props.expanded) {
          event.preventDefault()
          event.stopPropagation()
          close(true)
        }
      }}
      onFocusCapture={(event) => {
        // Only the open panel holds its order; the chip alone has none to keep still.
        if (props.expanded) {
          hold()
        }
        const row = revealWorkerDockRow(event.target)
        if (row) {
          const rowId = row.dataset.workerDockRow ?? null
          setFocused(rowId)
          if (rowId) {
            rememberFocus(rowId, row.closest('[data-native-chat-root]'))
          }
        }
      }}
      onBlurCapture={() =>
        queueMicrotask(() => {
          if (!root.current?.contains(document.activeElement)) {
            forgetFocus()
          }
          setFocused(
            document.activeElement?.closest<HTMLElement>('[data-worker-dock-row]')?.dataset
              .workerDockRow ?? null
          )
          release()
        })
      }
    >
      {/* The panel stacks 8px above the chip, which never moves; both are one hover zone. The chip
          comes first in the DOM, so Tab from it reaches the panel it discloses. */}
      <div
        ref={stack}
        className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col-reverse items-center gap-2"
      >
        <div
          ref={chipBox}
          data-worker-dock-chip=""
          className={cn(
            WORKER_DOCK_SURFACE_CLASS,
            // Above the panel, which a short pane may drop over it.
            'relative z-30 flex max-w-full overflow-hidden rounded-xl shadow-sm'
          )}
        >
          <WorkerDockPill
            pill={pill}
            glyph={
              !stopped &&
              (top
                ? topRow?.workflow?.state !== 'stopped' &&
                  workerDockGlyph({ ...top, retired: topRow?.retired })
                : (unlisted || !ownShown) && 'running')
            }
            label={chip.label}
            spokenLabel={chip.spoken}
            ariaLabel={ownShown ? undefined : chip.spoken}
            mark={workerDockChipMark({ ...named, workers })}
            latest={props.heldTitle ?? latest}
            total={named.total}
            expanded={props.expanded}
            listId={id}
            onToggle={(by) => {
              if (!hover.press(by)) {
                return
              }
              // Opening under a pointer already on the dock holds the order at once; closing keeps
              // it until the rows are gone.
              if (!props.expanded) {
                setHeld(root.current?.matches(':hover') ? sorted : null)
              }
              props.onExpandedChange(!props.expanded)
            }}
            onEnterList={() => navIds.length > 0 && focusRow(0)}
          />
        </div>
        {mounted ? (
          <div
            ref={card}
            data-worker-dock-panel=""
            data-worker-dock-card={props.expanded ? '' : undefined}
            data-state={props.expanded ? 'open' : 'closed'}
            // Leaving, the rows still draw but take no focus or presses.
            inert={!props.expanded}
            className={cn(
              WORKER_DOCK_SURFACE_CLASS,
              'relative z-20 flex w-full max-w-[36.25rem] origin-bottom flex-col rounded-xl shadow-floating',
              // The popover recipe, compositor-only: fade with a small rise and scale.
              'duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.985] data-[state=open]:slide-in-from-bottom-1 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.985] data-[state=closed]:slide-out-to-bottom-1 data-[state=closed]:fill-mode-forwards motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none',
              // Bridges the gap to the chip, so crossing it never leaves the hover zone.
              'after:absolute after:inset-x-0 after:top-full after:h-2.5',
              !props.expanded && 'pointer-events-none'
            )}
          >
            {bulk ? (
              <div className="@container/dock-header flex justify-end border-b border-border px-1.5 py-1">
                <WorkerDockHeadActions
                  stopAll={props.stopAll}
                  stopAllScope={workerDockStopAllScope(items, props.rows, elsewhere.lines > 0)}
                  clearable={clearable}
                  namesWorkers={workerDockClearNamesWorkers(items, isCommand)}
                  clearing={clearing}
                  onClearAll={() => {
                    props.onClearAll()
                    pill.current?.focus()
                  }}
                />
              </div>
            ) : null}
            <div className="@container/dock-list flex flex-col p-1.5">
              {/* Above the scrolling list, so row positions there are the list's own. */}
              {unlisted || unread ? (
                <p className="flex h-[30px] shrink-0 items-center px-2 text-xs text-muted-foreground">
                  {workerDockEmptyCopy(t, unlisted).note}
                </p>
              ) : null}
              <div
                ref={viewport}
                id={id}
                role="region"
                aria-label={workerDockRegionLabel(
                  t,
                  itemCounts.workers + elsewhere.lines,
                  itemCounts.subagents,
                  itemCounts.commands,
                  itemCounts.workflows
                )}
                className="scrollbar-sleek -mr-1.5 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
                style={{ maxHeight: budget, maskImage: fade }}
                onScroll={(event) => {
                  anchor.current =
                    workerDockScrollAnchorAt(
                      event.currentTarget,
                      small ? null : virtual,
                      listItems
                    ) ?? anchor.current
                  hold()
                  loadVisibleWindow()
                  refade()
                }}
                onKeyDown={(event) =>
                  moveWorkerDockListFocus(event, navIds, focusRow, pill.current)
                }
              >
                {/* As wide as the panel, not the scroller, so a scrollbar arriving never shifts the rows. */}
                <div className="relative overflow-x-clip" style={{ height: listHeight }}>
                  <WorkerDockGroupedRows
                    items={items}
                    drawn={visibleItems}
                    counts={itemCounts}
                    small={small}
                    measureRow={rowWindow.measureRow}
                    rows={props.rows}
                    mixed={mixed}
                    visible={props.visible}
                    pending={props.pending}
                    expandedDetail={props.expandedDetail}
                    opened={opened}
                    onOpen={onOpen}
                    onAction={onAction}
                    elsewhere={elsewhere.order}
                    onOpenElsewhere={onOpenElsewhere}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {[announced, count ? chip.elsewhereSpoken : ''].filter(Boolean).join(', ') || chip.spoken}
      </span>
    </div>
  )
}
