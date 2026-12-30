import { useCallback, type KeyboardEvent, type MutableRefObject } from 'react'
import type { BrowserAddressBarSuggestion } from './browser-address-bar-suggestions'
import {
  isRemovableHistoryRow,
  isRemoveRowShortcut
} from '../../history/browser-history-row-removal'

export function useBrowserAddressBarKeyDown({
  open,
  suggestions,
  selectedValue,
  selectedRow,
  switchFocused,
  prePreviewValueRef,
  handleEscapeKeyDown,
  removeSuggestion,
  handleTabKey,
  switchToTab,
  submitTypedValue,
  selectSuggestionAtIndex,
  restoreTypedQuery
}: {
  open: boolean
  suggestions: BrowserAddressBarSuggestion[]
  selectedValue: string
  selectedRow: BrowserAddressBarSuggestion | undefined
  switchFocused: boolean
  prePreviewValueRef: MutableRefObject<string | null>
  handleEscapeKeyDown: (event: KeyboardEvent<HTMLInputElement>) => boolean
  removeSuggestion: (row: BrowserAddressBarSuggestion) => void
  handleTabKey: (
    event: KeyboardEvent<HTMLInputElement>,
    row: BrowserAddressBarSuggestion | undefined
  ) => boolean
  switchToTab: (url: string) => void
  submitTypedValue: () => void
  selectSuggestionAtIndex: (index: number) => void
  restoreTypedQuery: () => void
}): (event: KeyboardEvent<HTMLInputElement>) => void {
  return useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (handleEscapeKeyDown(event)) {
        return
      }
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
        if (switchFocused) {
          switchToTab(selectedValue)
          return
        }
        // Enter follows the bar text, including the highlighted preview; direct row clicks select independently.
        submitTypedValue()
        return
      }

      if (!open || suggestions.length === 0) {
        return
      }

      const isPreviewing = prePreviewValueRef.current !== null

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const idx = suggestions.findIndex((s) => s.url === selectedValue)
        // Row zero already describes Enter; ArrowDown must advance instead of previewing it again.
        const next = idx !== -1 && idx < suggestions.length - 1 ? idx + 1 : 0
        selectSuggestionAtIndex(next)
        return
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault()
        const idx = suggestions.findIndex((s) => s.url === selectedValue)
        const startIdx = Math.max(idx, 0)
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
      selectedValue,
      selectedRow,
      switchFocused,
      prePreviewValueRef,
      handleEscapeKeyDown,
      removeSuggestion,
      handleTabKey,
      switchToTab,
      submitTypedValue,
      selectSuggestionAtIndex,
      restoreTypedQuery
    ]
  )
}
