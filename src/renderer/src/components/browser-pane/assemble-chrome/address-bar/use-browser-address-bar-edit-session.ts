import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { BrowserPage } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageAddress, toDisplayUrl } from '../../describe-page/browser-page-url-display'
import {
  consumeBrowserAddressBarEditSession,
  type BrowserAddressBarEditSession,
  type BrowserAddressBarPreview,
  type BrowserAddressBarSelection
} from '@/lib/browser/navigation/browser-address-bar-edit-session'

/** The suggestion-list state a resumed edit reopens in. */
export type BrowserAddressBarResumedChrome = {
  addressAtFocus: string | null | undefined
  suggestionsOpen: boolean
  preview: BrowserAddressBarPreview | null
}

/** What a pane hands its address bar so an interrupted edit is saved and picked back up. */
export type BrowserAddressBarEditSessionBinding = {
  pageId: string
  /** Null when this mount starts a fresh bar rather than resuming one. */
  resumed: BrowserAddressBarResumedChrome | null
}

/** Preserve draft, caret and suggestions across runtime-placement pane swaps; generation-only guest replacement keeps the same chrome mount. */
export function useBrowserAddressBarEditSession({
  page,
  addressBarInputRef,
  startAddressBarFocusGrab
}: {
  page: BrowserPage
  addressBarInputRef: RefObject<HTMLInputElement | null>
  startAddressBarFocusGrab: (selection?: BrowserAddressBarSelection) => () => void
}): {
  addressBarValue: string
  setAddressBarValue: (value: string) => void
  addressBarEditSession: BrowserAddressBarEditSessionBinding
} {
  const pageId = page.id
  const [addressBarValue, setAddressBarValue] = useState(() =>
    toDisplayUrl(getBrowserPageAddress(page))
  )
  const [resumed, setResumed] = useState<BrowserAddressBarResumedChrome | null>(null)
  const resumedPageIdRef = useRef<string | null>(null)
  const resumedSelectionRef = useRef<BrowserAddressBarSelection | null>(null)
  const pendingCaretRef = useRef<BrowserAddressBarEditSession | null>(null)

  // Resume the edit before guest attachment can take focus.
  useLayoutEffect(() => {
    // Consume once per mount; StrictMode’s intermediate save still holds the pre-resume value and must not overwrite the draft.
    if (resumedPageIdRef.current !== pageId) {
      resumedPageIdRef.current = pageId
      const session = consumeBrowserAddressBarEditSession(pageId)
      // Clear missing selections so a later page cannot inherit the prior caret.
      resumedSelectionRef.current = session?.selection ?? null
      if (session) {
        pendingCaretRef.current = session
        setAddressBarValue(session.draft)
        const { addressAtFocus, suggestionsOpen, preview } = session
        setResumed({ addressAtFocus, suggestionsOpen, preview })
      }
    }
    const selection = resumedSelectionRef.current
    if (!selection) {
      return
    }
    // Restart the focus grab after StrictMode cleanup cancels it; startAddressBarFocusGrab supersedes any previous grab.
    startAddressBarFocusGrab(selection)
  }, [pageId, startAddressBarFocusGrab])

  // Restore the caret once more after React commits the resumed value, then stop touching edits the user continues typing.
  useLayoutEffect(() => {
    const pending = pendingCaretRef.current
    if (!pending || pending.draft !== addressBarValue) {
      return
    }
    pendingCaretRef.current = null
    const input = addressBarInputRef.current
    if (!input || document.activeElement !== input) {
      return
    }
    input.setSelectionRange(
      pending.selection.start,
      pending.selection.end,
      pending.selection.direction
    )
  }, [addressBarInputRef, addressBarValue])

  return {
    addressBarValue,
    setAddressBarValue,
    addressBarEditSession: useMemo(() => ({ pageId, resumed }), [pageId, resumed])
  }
}
