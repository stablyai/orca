import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { saveBrowserAddressBarEditSession } from '@/lib/browser/navigation/browser-address-bar-edit-session'
import type { BrowserAddressBarEditSessionBinding } from './use-browser-address-bar-edit-session'

/** Carry a live edit and suggestion-list state to the replacement bar for the same page. */
export function useBrowserAddressBarEditHandoff({
  editSession,
  inputRef,
  addressAtFocusRef,
  prePreviewValueRef,
  previewedValueRef,
  openedAtRef,
  setSelectedValueOverride,
  setOpen,
  live
}: {
  editSession: BrowserAddressBarEditSessionBinding | null | undefined
  inputRef: RefObject<HTMLInputElement | null>
  addressAtFocusRef: MutableRefObject<string | null | undefined>
  /** The typed text while the bar shows a previewed or inline-completed suggestion. */
  prePreviewValueRef: MutableRefObject<string | null>
  previewedValueRef: MutableRefObject<string | null>
  openedAtRef: MutableRefObject<number>
  setSelectedValueOverride: (value: string | null) => void
  setOpen: (open: boolean) => void
  live: { value: string; open: boolean; inlineShown: boolean }
}): void {
  const editSessionPageId = editSession?.pageId ?? null
  const resumedChrome = editSession?.resumed ?? null
  const liveEditRef = useRef(live)
  useLayoutEffect(() => {
    liveEditRef.current = live
  })

  useLayoutEffect(() => {
    if (!resumedChrome) {
      return
    }
    // Restore after the pane’s layout resume reopens suggestions through focus; rearm blur grace to preserve the saved chrome state.
    addressAtFocusRef.current = resumedChrome.addressAtFocus
    if (resumedChrome.preview) {
      prePreviewValueRef.current = resumedChrome.preview.typedQuery
      previewedValueRef.current = resumedChrome.preview.previewedUrl
      setSelectedValueOverride(resumedChrome.preview.previewedUrl)
    }
    openedAtRef.current = Date.now()
    setOpen(resumedChrome.suggestionsOpen)
  }, [
    addressAtFocusRef,
    openedAtRef,
    prePreviewValueRef,
    previewedValueRef,
    resumedChrome,
    setOpen,
    setSelectedValueOverride
  ])

  // Save in layout cleanup before DOM removal; passive cleanup would see body focus and lose the edit.
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!editSessionPageId || !input) {
      return
    }
    return () => {
      // Only focused bars have edits to resume; idle bars must not seize focus or reopen suggestions.
      if (document.activeElement !== input) {
        return
      }
      const { value, open, inlineShown } = liveEditRef.current
      const typedQuery = prePreviewValueRef.current
      // Why: an inline completion is not kept across a remount, so hand on what was typed.
      const inlineTyped = inlineShown ? typedQuery : null
      saveBrowserAddressBarEditSession(editSessionPageId, {
        addressAtFocus: addressAtFocusRef.current,
        draft: inlineTyped ?? value,
        selection:
          inlineTyped !== null
            ? { start: inlineTyped.length, end: inlineTyped.length, direction: 'none' }
            : {
                start: input.selectionStart ?? input.value.length,
                end: input.selectionEnd ?? input.value.length,
                direction: input.selectionDirection ?? 'none'
              },
        suggestionsOpen: open,
        // The draft shows the readable path. Restore the row by key because workspaces can share a path.
        preview:
          typedQuery === null || inlineTyped !== null
            ? null
            : { typedQuery, previewedUrl: previewedValueRef.current ?? value }
      })
    }
  }, [addressAtFocusRef, editSessionPageId, inputRef, prePreviewValueRef, previewedValueRef])
}
