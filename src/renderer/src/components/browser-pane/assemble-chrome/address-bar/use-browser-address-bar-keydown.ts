import { useCallback, type KeyboardEvent, type MutableRefObject } from 'react'
import { useAppStore } from '@/store/index'
import {
  findBrowserAddressBarSuggestionIndex,
  type BrowserAddressBarSuggestion
} from './browser-address-bar-suggestions'
import {
  isRemovableHistoryRow,
  isRemoveRowShortcut
} from '../../history/browser-history-row-removal'

export function useBrowserAddressBarKeyDown({
  open,
  suggestions,
  selectedIndex,
  switchFocused,
  prePreviewValueRef,
  previewedValueRef,
  handleEscapeKeyDown,
  removeSuggestion,
  handleTabKey,
  switchToTab,
  selectDocument,
  submitTypedValue,
  selectSuggestionAtIndex,
  restoreTypedQuery
}: {
  open: boolean
  suggestions: BrowserAddressBarSuggestion[]
  selectedIndex: number
  switchFocused: boolean
  prePreviewValueRef: MutableRefObject<string | null>
  previewedValueRef: MutableRefObject<string | null>
  handleEscapeKeyDown: (event: KeyboardEvent<HTMLInputElement>) => boolean
  removeSuggestion: (row: BrowserAddressBarSuggestion) => void
  handleTabKey: (
    event: KeyboardEvent<HTMLInputElement>,
    row: BrowserAddressBarSuggestion | undefined
  ) => boolean
  switchToTab: (url: string) => void
  selectDocument?: (row: BrowserAddressBarSuggestion) => void
  submitTypedValue: () => void
  selectSuggestionAtIndex: (index: number) => void
  restoreTypedQuery: () => void
}): (event: KeyboardEvent<HTMLInputElement>) => void {
  return useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (handleEscapeKeyDown(event)) {
        return
      }
      const selectedRow = suggestions[selectedIndex]
      if (open && selectedRow && isRemovableHistoryRow(selectedRow) && isRemoveRowShortcut(event)) {
        event.preventDefault()
        removeSuggestion(selectedRow)
        return
      }

      if (handleTabKey(event, selectedRow)) {
        return
      }

      if (event.key === 'Enter' && open) {
        event.preventDefault()
        const previewedRow =
          suggestions[findBrowserAddressBarSuggestionIndex(suggestions, previewedValueRef.current)]
        if (switchFocused && selectedRow) {
          switchToTab(selectedRow.url)
        } else if (
          previewedRow?.docLocation &&
          previewedRow.url === event.currentTarget.value &&
          selectDocument &&
          // History outlives removed worktrees; the typed path still resolves in this workspace.
          useAppStore.getState().getKnownWorktreeById(previewedRow.docLocation.worktreeId)
        ) {
          selectDocument(previewedRow)
        } else {
          submitTypedValue()
        }
        return
      }

      if (!open || suggestions.length === 0) {
        return
      }

      const isPreviewing = prePreviewValueRef.current !== null

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        // Row zero already describes Enter; ArrowDown must advance instead of previewing it again.
        selectSuggestionAtIndex((selectedIndex + 1) % suggestions.length)
        return
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault()
        const startIdx = Math.max(selectedIndex, 0)
        if (!isPreviewing) {
          const next = startIdx > 0 ? startIdx - 1 : suggestions.length - 1
          selectSuggestionAtIndex(next)
          return
        }
        if (startIdx <= 0) {
          restoreTypedQuery()
          return
        }
        selectSuggestionAtIndex(startIdx - 1)
      }
    },
    [
      open,
      suggestions,
      selectedIndex,
      switchFocused,
      prePreviewValueRef,
      previewedValueRef,
      handleEscapeKeyDown,
      removeSuggestion,
      handleTabKey,
      switchToTab,
      selectDocument,
      submitTypedValue,
      selectSuggestionAtIndex,
      restoreTypedQuery
    ]
  )
}
