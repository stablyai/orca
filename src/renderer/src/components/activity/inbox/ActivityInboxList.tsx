// The inbox rows as a virtual list: flat when grouping is off, one collapsible header per bot (plus the
// no-bot remainder) when on. Owns the collapsed-groups state, which no other surface needs.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import {
  activityInboxListRows,
  groupActivityInboxEntries,
  toggleActivityInboxGroupCollapsed,
  visibleActivityInboxEntries,
  type ActivityInboxListRow
} from './activity-inbox-grouping'
import { ActivityInboxGroupHeader } from './ActivityInboxGroupHeader'
import { ActivityInboxEntryRow, type ActivityInboxEntry } from './activity-inbox-entries'
import type { AgentPaneThread } from '../threads/activity-thread-types'

const NO_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()
const getActivityInboxListRowKey = (row: ActivityInboxListRow): string =>
  row.type === 'header' ? `header:${row.group.key}` : row.entry.key
// Title, two body lines and the context line; rows measure themselves once mounted.
const ROW_HEIGHT_ESTIMATE_PX = 96

export function useActivityInboxGroups(
  shownEntries: readonly ActivityInboxEntry[],
  groupingOn: boolean
): {
  listRows: ActivityInboxListRow[]
  /** Visible entries' keys only: collapsed groups' rows are hidden, so keyboard navigation skips them. */
  orderedKeys: string[]
  collapsedGroups: ReadonlySet<string>
  onToggleGroup: (groupKey: string) => void
} {
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(NO_COLLAPSED_GROUPS)
  const onToggleGroup = useCallback(
    (groupKey: string) =>
      setCollapsedGroups((collapsed) => toggleActivityInboxGroupCollapsed(collapsed, groupKey)),
    []
  )
  const groups = useMemo(
    () => groupActivityInboxEntries(shownEntries, groupingOn),
    [shownEntries, groupingOn]
  )
  const listRows = useMemo(
    () => activityInboxListRows(groups, collapsedGroups, groupingOn),
    [groups, collapsedGroups, groupingOn]
  )
  const orderedKeys = useMemo(
    () => visibleActivityInboxEntries(groups, collapsedGroups).map((entry) => entry.key),
    [groups, collapsedGroups]
  )
  return { listRows, orderedKeys, collapsedGroups, onToggleGroup }
}

export function ActivityInboxList({
  listRows,
  collapsedGroups,
  onToggleGroup,
  selectedKey,
  popoverItemKey,
  activeRowKey,
  picking,
  scrollElement,
  listRef,
  listLabel,
  onKeyDown,
  onFocus,
  onPopoverOpenChange,
  onClosePopover,
  onOpened,
  onOpenThread
}: {
  listRows: readonly ActivityInboxListRow[]
  collapsedGroups: ReadonlySet<string>
  onToggleGroup: (groupKey: string) => void
  selectedKey: string | null
  popoverItemKey: string | null
  activeRowKey?: string
  picking: boolean
  scrollElement: HTMLDivElement | null
  listRef: React.RefObject<HTMLDivElement | null>
  listLabel: string
  onKeyDown: React.KeyboardEventHandler<HTMLDivElement>
  onFocus: React.FocusEventHandler<HTMLDivElement>
  onPopoverOpenChange: (key: string, open: boolean) => void
  onClosePopover: () => void
  onOpened: (entry: ActivityInboxEntry) => void
  onOpenThread: (thread: AgentPaneThread) => void
}): React.JSX.Element {
  // Crossing the virtualization threshold remounts the header button and drops focus to the body.
  // The virtualizer starts at the pre-toggle scrollTop with estimated sizes, so the toggled header can
  // fall outside the first window; force-render it until focus lands and stays there, or the user moves on.
  const [pendingGroupKey, setPendingGroupKey] = useState<string | null>(null)
  const landedGroupFocusRef = useRef(false)
  // Latched when focus or pointer moves anywhere but the pending header while a restore is outstanding:
  // checking only the active element at mount misses focus-elsewhere followed by blur back to the body.
  const movedOnGroupFocusRef = useRef(false)
  const handleToggleGroup = useCallback(
    (groupKey: string) => {
      landedGroupFocusRef.current = false
      movedOnGroupFocusRef.current = false
      setPendingGroupKey(groupKey)
      onToggleGroup(groupKey)
    },
    [onToggleGroup]
  )
  const forcedHeaderKeys = useMemo(
    () => (pendingGroupKey === null ? undefined : new Set([`header:${pendingGroupKey}`])),
    [pendingGroupKey]
  )
  const restorePendingGroupFocus = useCallback(() => {
    if (pendingGroupKey === null) {
      return
    }
    if (!listRows.some((row) => row.type === 'header' && row.group.key === pendingGroupKey)) {
      landedGroupFocusRef.current = false
      setPendingGroupKey(null)
      return
    }
    const active = document.activeElement
    // Compared raw, not through a selector: a group key may hold characters a selector must escape.
    if (
      active instanceof HTMLElement &&
      active.getAttribute('data-group-key') === pendingGroupKey
    ) {
      landedGroupFocusRef.current = true
      return
    }
    if (active && active !== document.body) {
      landedGroupFocusRef.current = false
      setPendingGroupKey(null)
      return
    }
    // Focus already landed once and later dropped to the body: the user left, so never steal it back.
    if (landedGroupFocusRef.current) {
      landedGroupFocusRef.current = false
      setPendingGroupKey(null)
      return
    }
    if (movedOnGroupFocusRef.current) {
      movedOnGroupFocusRef.current = false
      setPendingGroupKey(null)
      return
    }
    for (const header of listRef.current?.querySelectorAll('[data-group-key]') ?? []) {
      if (
        header.getAttribute('data-group-key') === pendingGroupKey &&
        header instanceof HTMLElement
      ) {
        header.focus({ preventScroll: true })
        if (document.activeElement === header) {
          landedGroupFocusRef.current = true
        }
        return
      }
    }
  }, [listRef, listRows, pendingGroupKey])
  // Retries every render until focus lands, and on the header reporting a late child-only mount.
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- no deps array is the retry; clearing pending ends the chain
  useEffect(() => {
    restorePendingGroupFocus()
  })
  useEffect(() => {
    if (pendingGroupKey === null) {
      return
    }
    const markMovedOn = (target: EventTarget | null): void => {
      const key =
        target instanceof Element
          ? target.closest('[data-group-key]')?.getAttribute('data-group-key')
          : null
      if (key !== pendingGroupKey) {
        movedOnGroupFocusRef.current = true
      }
    }
    const onFocusIn = (event: FocusEvent): void => markMovedOn(event.target)
    const onPointerDown = (event: PointerEvent): void => markMovedOn(event.target)
    const onWindowBlur = (): void => {
      movedOnGroupFocusRef.current = true
    }
    // Capture phase, so a descendant stopping propagation cannot hide the gesture. Window blur covers
    // focus leaving the document entirely (e.g. Tab past the last control), which fires no focusin.
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [pendingGroupKey])
  const renderRow = useCallback(
    (row: ActivityInboxListRow) => {
      if (row.type === 'header') {
        return (
          <ActivityInboxGroupHeader
            key={`header:${row.group.key}`}
            group={row.group}
            collapsed={collapsedGroups.has(row.group.key)}
            onToggle={handleToggleGroup}
            onPendingFocusMount={
              pendingGroupKey === row.group.key ? restorePendingGroupFocus : undefined
            }
          />
        )
      }
      const entry = row.entry
      return (
        <ActivityInboxEntryRow
          key={entry.key}
          entry={entry}
          isFirst={row.groupFirst}
          selected={entry.key === selectedKey}
          popoverOpen={entry.key === popoverItemKey}
          onPopoverOpenChange={onPopoverOpenChange}
          onClosePopover={onClosePopover}
          onOpened={onOpened}
          onOpenThread={onOpenThread}
        />
      )
    },
    [
      collapsedGroups,
      handleToggleGroup,
      pendingGroupKey,
      restorePendingGroupFocus,
      selectedKey,
      popoverItemKey,
      onPopoverOpenChange,
      onClosePopover,
      onOpened,
      onOpenThread
    ]
  )
  return (
    <div
      ref={listRef}
      role="list"
      aria-label={listLabel}
      data-picking={picking ? 'true' : undefined}
      className="group/inbox isolate"
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <VirtualizedList
        rows={listRows}
        getRowKey={getActivityInboxListRowKey}
        renderRow={renderRow}
        scrollElement={scrollElement}
        estimateRowHeightPx={ROW_HEIGHT_ESTIMATE_PX}
        forceMountedRowKeys={forcedHeaderKeys}
        activeRowKey={activeRowKey}
        revealActiveRowOnKeyChangeOnly
      />
    </div>
  )
}
