import { useTranslate } from '@/i18n/use-translate'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor } from '@tanstack/react-virtual'
import { useNativeChatToolRunWindow } from '../../runs/use-native-chat-tool-run-window'
import { workerDockClearable } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { workerDockRowTitle, type WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockGroupedRows } from './WorkerDockGroupedRows'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { cn } from '@/lib/class-names'
import { workerDockChip, workerDockSummary } from './worker-dock-summary'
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
  workerDockListKeyTarget,
  workerDockScrollAnchorAt,
  workerDockScrollFade,
  type WorkerDockScrollAnchor
} from './worker-dock-scroll-anchor'
import { WorkerDockHeadActions } from './WorkerDockHeadActions'
import { useWorkerDockCardFocus } from './use-worker-dock-card-focus'
import { useWorkerDockViewportReads } from './use-worker-dock-viewport-reads'
import { useWorkerDockCardBudget, WORKER_DOCK_ROW } from './use-worker-dock-card-budget'
import { useWorkerDockDetailReads } from './use-worker-dock-detail-reads'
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
  countIdentities?: readonly { id: string; state: WorkerDockRowView['state']; kind?: string }[]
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
  onOpen: (row: WorkerDockRowView, opener: HTMLElement) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onClearAll: () => void
  loadWindow?: (anchor: string) => Promise<void>
  /** Work running in chats this chat handed work to: read-only rows after its own workers. */
  elsewhere?: readonly WorkerDockElsewhereEntry[]
  onOpenElsewhere?: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}) {
  const t = useTranslate()
  const onOpen = useLatestHandler(props.onOpen)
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
  // The list's rows, one windowed list: this chat's workers, then its delegated chats.
  const listItems = useMemo(
    () => (elsewhere.order.length ? [...items, ...elsewhere.order] : items),
    [items, elsewhere.order]
  )
  const listRows = listItems.length
  const smallRoster = listRows <= 30
  // Every shown Other chats row counts, openable or not; only openable ones take focus.
  const shown = ownShown || elsewhere.lines > 0
  const mounted = useWorkerDockPresence(props.expanded)
  const activeIndex = useMemo(
    () => listItems.findIndex((row) => row.id === focused),
    [listItems, focused]
  )
  const rowKeys = useMemo(() => listItems.map((item) => ({ key: item.id })), [listItems])
  const estimateSize = useCallback(() => WORKER_DOCK_ROW, [])
  const extractRange = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indices = defaultRangeExtractor(range)
      return activeIndex >= 0 && !indices.includes(activeIndex)
        ? [...indices, activeIndex].sort((a, b) => a - b)
        : indices
    },
    [activeIndex]
  )
  const rowWindow = useNativeChatToolRunWindow({
    rows: rowKeys,
    getScrollElement: () => viewport.current,
    isVisible: props.visible,
    drawsEveryRow: smallRoster,
    estimateSize,
    rangeExtractor: extractRange,
    enabled: mounted && !smallRoster
  })
  const small = rowWindow.drawsEveryRow
  const virtual = rowWindow.virtualizer
  const visibleItems = rowWindow.drawn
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
  // Re-read after the list's size changes; scrolling re-reads it from onScroll.
  useLayoutEffect(() => refade(), [refade, props.expanded, listRows, budget])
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
  const drawnActions = `${shown && props.expanded}:${Boolean(props.stopAll)}:${clearable >= 2}`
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
  if (!shown) {
    return null
  }
  const own = workerDockChip(t, {
    summary,
    rows: itemCounts,
    empty: top ? null : workerDockEmptyCopy(t, unlisted).title
  })
  const chip = workerDockElsewhereChip(t, own, ownShown, elsewhere.running)
  const named = chip.named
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
        const row =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('[data-worker-dock-row]')
            : null
        if (row) {
          const rowId = row.dataset.workerDockRow ?? null
          setFocused(rowId)
          if (rowId) {
            rememberFocus(rowId, row.closest('[data-native-chat-root]'))
          }
          row.scrollIntoView({ block: 'nearest' })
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
              top
                ? workerDockGlyph({ ...top, retired: topRow?.retired })
                : (unlisted || !ownShown) && 'running'
            }
            label={chip.label}
            spokenLabel={chip.spoken}
            ariaLabel={ownShown ? undefined : chip.spoken}
            commandsOnly={named.commands > 0 && named.workers === 0}
            latest={topRow ? workerDockSpokenTitle(topRow.kind, workerDockRowTitle(topRow)) : count}
            total={named.total}
            expanded={props.expanded}
            listId={id}
            onToggle={(by) => {
              hover.press(by)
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
                  stopAllScope={workerDockStopAllScope(items, props.rows)}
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
            <div className="flex flex-col p-1.5">
              <div
                ref={viewport}
                id={id}
                role="region"
                aria-label={workerDockRegionLabel(t, named.workers, named.commands)}
                className="scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain"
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
                onKeyDown={(event) => {
                  const next = workerDockListKeyTarget(event, navIds)
                  if (next !== null) {
                    event.preventDefault()
                    if (next === 'chip') {
                      pill.current?.focus()
                    } else {
                      focusRow(next)
                    }
                  }
                }}
              >
                {unlisted || unread ? (
                  <p className="flex h-[30px] items-center px-2 text-xs text-muted-foreground">
                    {workerDockEmptyCopy(t, unlisted).note}
                  </p>
                ) : null}
                <div style={{ height: small ? 'auto' : rowWindow.totalSize, position: 'relative' }}>
                  <WorkerDockGroupedRows
                    items={items}
                    drawn={visibleItems}
                    agentRows={itemCounts.workers}
                    grouped={itemCounts.workers > 0 && itemCounts.commands > 0}
                    small={small}
                    measureRow={rowWindow.measureRow}
                    rows={props.rows}
                    mixed={mixed}
                    visible={props.visible}
                    pending={props.pending}
                    onOpen={onOpen}
                    onAction={onAction}
                    elsewhere={elsewhere.order}
                    divided={itemCounts.commands > 0}
                    onOpenElsewhere={onOpenElsewhere}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {[count, count ? chip.elsewhereSpoken : ''].filter(Boolean).join(', ') || chip.spoken}
      </span>
    </div>
  )
}
