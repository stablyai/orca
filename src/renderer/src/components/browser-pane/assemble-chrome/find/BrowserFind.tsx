import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronUp, ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getFindRequestQuery } from '@/lib/text-search/find-query-bounds'
import {
  consumeBrowserFindQuery,
  saveBrowserFindQuery
} from '@/lib/browser/navigation/browser-find-session'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { useGuestEscape } from '../../host-guest/input/use-guest-escape'
import type { BrowserFindResultEvent, BrowserFindTarget } from './browser-find-target'
import { resetBrowserPinchZoom } from '../../host-guest/viewport/browser-pinch-zoom'
import { subscribeBrowserFindFocus } from './browser-find-focus-request'
import { BROWSER_FIND_BAR_ATTRIBUTE } from '../../annotate/palette/use-palette-top-offset'

type BrowserFindProps = {
  browserPageId: string
  isOpen: boolean
  onClose: () => void
  webviewRef: React.RefObject<BrowserFindTarget | null>
  /** Bumped whenever the pane swaps in a new guest under the same mount; rebinds the listener. */
  guestGeneration?: number | null
}

export default function BrowserFind({
  browserPageId,
  isOpen,
  onClose,
  webviewRef,
  guestGeneration = null
}: BrowserFindProps): React.JSX.Element | null {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const wasOpenRef = useRef(isOpen)
  const queryRef = useRef('')
  const activeFindRef = useRef<{
    query: string
    guestGeneration: number | null
    webview: BrowserFindTarget
    requestId: number
  } | null>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{
    query: string
    guestGeneration: number | null
    activeMatch: number
    totalMatches: number
  } | null>(null)
  const requestQuery = getFindRequestQuery(query)
  const currentResult =
    result?.query === requestQuery && result.guestGeneration === guestGeneration ? result : null
  const activeMatch = currentResult?.activeMatch ?? 0
  const totalMatches = currentResult?.totalMatches ?? 0

  useLayoutEffect(() => {
    const restoredQuery = consumeBrowserFindQuery(browserPageId)
    if (restoredQuery) {
      setQuery(restoredQuery)
    }
    return () => saveBrowserFindQuery(browserPageId, queryRef.current)
  }, [browserPageId])

  useEffect(() => {
    queryRef.current = query
  }, [query])

  const safeFindInPage = useCallback(
    (text: string, opts?: { forward?: boolean; findNext?: boolean }): void => {
      const webview = webviewRef.current
      if (!webview || !text) {
        return
      }
      void resetBrowserPinchZoom(webview)
      try {
        const requestId = webview.findInPage(text, opts)
        activeFindRef.current = { query: text, guestGeneration, webview, requestId }
      } catch {
        // Ignore guest teardown races during navigation or tab close.
      }
    },
    [webviewRef, guestGeneration]
  )

  const safeStopFindInPage = useCallback((): void => {
    const webview = webviewRef.current
    if (!webview) {
      return
    }
    try {
      webview.stopFindInPage('clearSelection')
    } catch {
      // Why: same teardown race as safeFindInPage.
    }
  }, [webviewRef])

  // Electron findNext:true starts a new session; advancing the current selection requires false.
  const isCurrentFind = useCallback(
    (): boolean =>
      activeFindRef.current?.query === requestQuery &&
      activeFindRef.current.guestGeneration === guestGeneration &&
      activeFindRef.current.webview === webviewRef.current,
    [requestQuery, guestGeneration, webviewRef]
  )

  const findNext = useCallback(() => {
    if (requestQuery) {
      const findNext = !isCurrentFind()
      safeFindInPage(requestQuery, { forward: true, findNext })
    }
  }, [requestQuery, safeFindInPage, isCurrentFind])

  const findPrevious = useCallback(() => {
    if (requestQuery) {
      const findNext = !isCurrentFind()
      safeFindInPage(requestQuery, { forward: false, findNext })
    }
  }, [requestQuery, safeFindInPage, isCurrentFind])

  const focusInput = useCallback((): void => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useEffect(() => {
    if (isOpen) {
      focusInput()
    } else {
      safeStopFindInPage()
    }
  }, [isOpen, focusInput, safeStopFindInPage])

  // Mod+F while the bar is open re-takes the keyboard, as in Chrome.
  useEffect(() => subscribeBrowserFindFocus(browserPageId, focusInput), [browserPageId, focusInput])

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen) {
      activeFindRef.current = null
      return
    }
    if (!requestQuery) {
      activeFindRef.current = null
      safeStopFindInPage()
      return
    }

    // A reopen or a changed query starts a fresh session, so findNext must be true here.
    const runFind = (): void => {
      if (isCurrentFind()) {
        return
      }
      safeFindInPage(requestQuery, { findNext: true })
    }
    if (!wasOpen) {
      runFind()
      return
    }
    // Debounce typing to avoid highlight flashes; reopening and Enter still use the live query.
    const id = window.setTimeout(runFind, 200)
    return () => window.clearTimeout(id)
  }, [isOpen, requestQuery, safeFindInPage, safeStopFindInPage, isCurrentFind])

  // Rebind on generation changes: client-hosted restart swaps the guest without remounting or closing Find.
  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || !isOpen) {
      return
    }
    const handleFoundInPage = (event: BrowserFindResultEvent): void => {
      const activeFind = activeFindRef.current
      if (
        !activeFind ||
        activeFind.webview !== webview ||
        activeFind.guestGeneration !== guestGeneration ||
        activeFind.requestId !== event.result.requestId
      ) {
        return
      }
      const { activeMatchOrdinal, matches } = event.result
      setResult({
        query: activeFind.query,
        guestGeneration,
        activeMatch: activeMatchOrdinal,
        totalMatches: matches
      })
    }
    webview.addEventListener('found-in-page', handleFoundInPage)
    return () => {
      try {
        webview.removeEventListener('found-in-page', handleFoundInPage)
      } catch {
        // Why: webview may be destroyed during cleanup.
      }
    }
  }, [webviewRef, isOpen, guestGeneration])

  if ((!isOpen || !requestQuery) && result !== null) {
    setResult(null)
  }

  const closeBar = useCallback((): void => {
    // Before the bar unmounts its focused control, which would drop focus on <body>.
    requestBrowserFocus({ pageId: browserPageId, target: 'webview' })
    onClose()
  }, [browserPageId, onClose])

  // Like Chrome, Escape typed in the page closes the bar.
  useGuestEscape(browserPageId, isOpen, onClose)

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.stopPropagation()

      if (e.key === 'Escape') {
        closeBar()
      }
    },
    [closeBar]
  )

  // Why: stepping only from the input leaves Enter on a focused bar button to its native click.
  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter') {
        return
      }
      if (e.shiftKey) {
        findPrevious()
      } else {
        findNext()
      }
    },
    [findNext, findPrevious]
  )

  if (!isOpen) {
    return null
  }

  return (
    <div
      {...{ [BROWSER_FIND_BAR_ATTRIBUTE]: '' }}
      className="absolute top-2 right-2 z-50 flex items-center justify-end gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 text-popover-foreground shadow-floating backdrop-blur-sm"
      style={{ width: 300, maxWidth: 'calc(100% - 16px)' }}
      onKeyDown={handleKeyDown}
    >
      <ImeInput
        ref={inputRef}
        onKeyDown={handleInputKeyDown}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('auto.components.browser.pane.BrowserFind.636a69cd66', 'Find in page...')}
        className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
      />

      {/* Why: a pending request has no count yet; blank avoids flashing "No matches". */}
      {query && (currentResult !== null || !requestQuery) ? (
        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {totalMatches > 0
            ? t('auto.components.browser.pane.BrowserFind.fc63f336aa', '{{value0}} of {{value1}}', {
                value0: activeMatch,
                value1: totalMatches
              })
            : t('auto.components.browser.pane.BrowserFind.7baca7b1b8', 'No matches')}
        </span>
      ) : null}

      <div className="mx-0.5 h-4 w-px bg-border" />

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={findPrevious}
        className="shrink-0"
        title={t('auto.components.browser.pane.BrowserFind.ca7aebbd7f', 'Previous match')}
      >
        <ChevronUp size={14} />
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={findNext}
        className="shrink-0"
        title={t('auto.components.browser.pane.BrowserFind.5c0c02ae76', 'Next match')}
      >
        <ChevronDown size={14} />
      </Button>

      <div className="mx-0.5 h-4 w-px bg-border" />

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={closeBar}
        className="shrink-0"
        title={t('auto.components.browser.pane.BrowserFind.c9d5f63fdc', 'Close')}
      >
        <X size={14} />
      </Button>
    </div>
  )
}
