import type React from 'react'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useCallback, useMemo, useState } from 'react'
import {
  COMBINED_SEARCH_LISTBOX_ID,
  getCombinedSearchOptionId,
  moveActiveCombinedSearchIndex,
  resolveActiveCombinedSearchIndex,
  TEXT_FIRST_ACTIVE_KEY,
  type CombinedSearchRow,
  type CombinedSearchRowModel
} from './combined-search-rows'

/** Opens the highlighted row's context menu from the keyboard, as a right click on it would. */
function openActiveRowMenu(activeIndex: number, listboxId: string): boolean {
  const row = document.getElementById(getCombinedSearchOptionId(activeIndex, listboxId))
  if (!row?.matches('[data-slot="context-menu-trigger"]')) {
    return false
  }
  const rect = row.getBoundingClientRect()
  return !row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 16,
      clientY: rect.top + rect.height / 2
    })
  )
}

/** Focus stays in the field; ↑/↓ move a highlighted row tracked by key so arriving results never shift it. */
export function useCombinedSearchNavigation({
  listboxId = COMBINED_SEARCH_LISTBOX_ID,
  query,
  canSearchText,
  editGeneration,
  model,
  namesLoading,
  inputRef,
  clearQuery,
  retireLatch,
  onDismiss,
  openRow,
  onSearchText
}: {
  /** This instance's listbox id, so keyboard menu lookup stays in its own pane. */
  listboxId?: string
  query: string
  /** The draft may run a text scan, so Cmd/Ctrl+Enter starts one. */
  canSearchText: boolean
  /** Advances on every edit, so a remembered row never revives after editing away and back. */
  editGeneration: number
  model: CombinedSearchRowModel
  namesLoading: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  clearQuery: () => void
  /** Escape on an empty field leaves search, so an earlier Find no longer implies text intent. */
  retireLatch: () => void
  /** Runs when Escape dismisses an empty search field. */
  onDismiss?: () => void
  openRow: (row: CombinedSearchRow, permanent: boolean) => void
  onSearchText: () => void
}): {
  activeIndex: number
  activateRow: (row: CombinedSearchRow, index: number, permanent?: boolean) => void
  handleKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
} {
  const [active, setActive] = useState<{ query: string; edit: number; key: string | null }>({
    query: '',
    edit: -1,
    key: null
  })
  const activeKey = active.query === query && active.edit === editGeneration ? active.key : null
  const activeIndex = useMemo(
    () => resolveActiveCombinedSearchIndex(model, activeKey, { namesLoading }),
    [activeKey, model, namesLoading]
  )
  const remember = useCallback(
    (key: string | null) => setActive({ query, edit: editGeneration, key }),
    [editGeneration, query]
  )

  const activateRow = useCallback(
    (row: CombinedSearchRow, index: number, permanent = false) => {
      if (row.type === 'search-text') {
        // Search text never opens anything, so a permanent-open gesture is not a request to search.
        if (permanent) {
          return
        }
        // The row turns into a non-selectable pending row; the highlight follows the text results.
        remember(TEXT_FIRST_ACTIVE_KEY)
        openRow(row, false)
        return
      }
      remember(model.getKey(index))
      openRow(row, permanent)
    },
    [model, openRow, remember]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.nativeEvent.isComposing) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (query) {
          clearQuery()
        } else {
          retireLatch()
          inputRef.current?.blur()
          onDismiss?.()
        }
        return
      }
      if (!query.trim()) {
        return
      }
      const activeRow = activeIndex === -1 ? undefined : model.getRow(activeIndex)
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        if (activeRow && openActiveRowMenu(activeIndex, listboxId)) {
          event.preventDefault()
        }
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const next = moveActiveCombinedSearchIndex(
          model,
          activeIndex,
          event.key === 'ArrowDown' ? 1 : -1
        )
        if (next !== -1) {
          remember(model.getKey(next))
        } else if (activeKey === TEXT_FIRST_ACTIVE_KEY) {
          remember(null)
        }
        return
      }
      if (event.key !== 'Enter' || event.altKey) {
        return
      }
      event.preventDefault()
      if (event.metaKey || event.ctrlKey) {
        if (isScreenSubmitShortcut(event) && !event.repeat && canSearchText) {
          event.stopPropagation()
          remember(TEXT_FIRST_ACTIVE_KEY)
          onSearchText()
        }
        return
      }
      if (activeRow) {
        activateRow(activeRow, activeIndex)
      }
    },
    [
      activateRow,
      activeIndex,
      activeKey,
      canSearchText,
      clearQuery,
      inputRef,
      listboxId,
      model,
      onDismiss,
      onSearchText,
      query,
      remember,
      retireLatch
    ]
  )

  return { activeIndex, activateRow, handleKeyDown }
}
