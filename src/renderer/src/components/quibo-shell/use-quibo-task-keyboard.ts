import type React from 'react'
import { useActivityInboxKeyboard } from '../activity/inbox/use-activity-inbox-keyboard'
import {
  getAutomationListArrowNavigationTarget,
  getAutomationListEnterNavigationTarget,
  shouldHandleAutomationListSearchArrowKey,
  shouldHandleAutomationListSearchEnterKey,
  type AutomationListArrowKey
} from '../automations/listing/automation-list-keyboard-navigation'

// The names `useActivityInboxKeyboard` looks for.
export const TASK_ROW = 'data-activity-inbox-key'
const ROW_BUTTON = '[data-activity-inbox-row-button]'

const ARROWS: Readonly<Record<string, AutomationListArrowKey>> = {
  ArrowDown: 'ArrowDown',
  j: 'ArrowDown',
  ArrowUp: 'ArrowUp',
  k: 'ArrowUp'
}
const never = (): boolean => false
const nothing = (): void => {}

export function taskRowButton(list: HTMLElement | null, id: string): HTMLElement | null {
  const row = [...(list?.querySelectorAll(`[${TASK_ROW}]`) ?? [])].find(
    (found) => found.getAttribute(TASK_ROW) === id
  )
  return row?.querySelector<HTMLElement>(ROW_BUTTON) ?? null
}

/** The row next to a group header, or to anything else in the list that is not a row. */
function rowBeside(list: HTMLElement, from: Element, arrow: AutomationListArrowKey) {
  const wanted =
    arrow === 'ArrowDown' ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
  const rows = [...list.querySelectorAll<HTMLElement>(ROW_BUTTON)].filter(
    (row) => (from.compareDocumentPosition(row) & wanted) !== 0
  )
  return (arrow === 'ArrowDown' ? rows[0] : rows.at(-1)) ?? null
}

const hasModifier = (event: React.KeyboardEvent): boolean =>
  event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing

/** Keys of the task list: only for focus inside the view, or on the open drawer's panel. */
export function useQuiboTaskKeyboard({
  listRef,
  searchRef,
  orderedIds,
  selectedId,
  onOpen
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  searchRef: React.RefObject<HTMLInputElement | null>
  orderedIds: readonly string[]
  selectedId: string | null
  onOpen: (id: string) => void
}) {
  const inbox = useActivityInboxKeyboard({
    listRef,
    fallbackFocusRef: searchRef,
    orderedKeys: orderedIds,
    onToggleRead: never,
    onClear: never,
    onPick: nothing,
    onDropPicks: never,
    onMarkAllRead: nothing
  })
  const shown = (id: string | null): id is string => id !== null && orderedIds.includes(id)
  const navigation = () => ({
    items: orderedIds.map((id) => ({ id, kind: 'local' as const })),
    selectedId: shown(selectedId) ? selectedId : null,
    selectedExternalKey: null
  })
  const neighbour = (key: AutomationListArrowKey): string | null =>
    getAutomationListArrowNavigationTarget({ ...navigation(), key })?.id ?? null

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    const target = event.target
    // A menu or dialog opened from here is elsewhere in the page but its keys still arrive.
    if (
      event.defaultPrevented ||
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target)
    ) {
      return
    }
    if (target === searchRef.current) {
      if (shouldHandleAutomationListSearchArrowKey(event)) {
        event.preventDefault()
        const id = neighbour(ARROWS[event.key])
        if (id) {
          taskRowButton(listRef.current, id)?.focus()
        }
      } else if (shouldHandleAutomationListSearchEnterKey(event)) {
        event.preventDefault()
        const first = getAutomationListEnterNavigationTarget(navigation())
        if (first) {
          onOpen(first.id)
        }
      }
      return
    }
    if (hasModifier(event) || target.closest('input, textarea, [contenteditable="true"]')) {
      return
    }
    if (event.key === '/') {
      event.preventDefault()
      searchRef.current?.focus()
      return
    }
    inbox.onKeyDown(event)
    const arrow = ARROWS[event.key]
    const list = listRef.current
    if (event.defaultPrevented || !arrow || !list) {
      return
    }
    event.preventDefault()
    const id = neighbour(arrow)
    const row = list.contains(target)
      ? rowBeside(list, target, arrow)
      : taskRowButton(list, (shown(selectedId) ? selectedId : id) ?? '')
    row?.focus()
  }

  /** While the drawer's panel has the focus, the arrows open the next or previous ticket. */
  const onPanelKey = (event: React.KeyboardEvent): void => {
    if (hasModifier(event)) {
      return
    }
    if (event.key === '/') {
      event.preventDefault()
      searchRef.current?.focus()
      return
    }
    const arrow = ARROWS[event.key]
    const id = arrow && neighbour(arrow)
    if (id) {
      event.preventDefault()
      onOpen(id)
      taskRowButton(listRef.current, id)?.scrollIntoView({ block: 'nearest' })
    }
  }

  const tabStop = shown(inbox.focusedKey)
    ? inbox.focusedKey
    : shown(selectedId)
      ? selectedId
      : (orderedIds[0] ?? null)
  return { tabStop, onKeyDown, onFocus: inbox.onFocus, onPanelKey }
}
