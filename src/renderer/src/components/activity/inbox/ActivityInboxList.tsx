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
  const pendingGroupFocusRef = useRef<string | null>(null)
  const handleToggleGroup = useCallback(
    (groupKey: string) => {
      pendingGroupFocusRef.current = groupKey
      onToggleGroup(groupKey)
    },
    [onToggleGroup]
  )
  useEffect(() => {
    const groupKey = pendingGroupFocusRef.current
    if (groupKey === null) {
      return
    }
    pendingGroupFocusRef.current = null
    if (document.activeElement && document.activeElement !== document.body) {
      return
    }
    // Compared raw, not through a selector: a group key may hold characters a selector must escape.
    for (const header of listRef.current?.querySelectorAll('[data-group-key]') ?? []) {
      if (header.getAttribute('data-group-key') === groupKey && header instanceof HTMLElement) {
        header.focus({ preventScroll: true })
        return
      }
    }
  })
  const renderRow = useCallback(
    (row: ActivityInboxListRow) => {
      if (row.type === 'header') {
        return (
          <ActivityInboxGroupHeader
            key={`header:${row.group.key}`}
            group={row.group}
            collapsed={collapsedGroups.has(row.group.key)}
            onToggle={handleToggleGroup}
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
        activeRowKey={activeRowKey}
        revealActiveRowOnKeyChangeOnly
      />
    </div>
  )
}
