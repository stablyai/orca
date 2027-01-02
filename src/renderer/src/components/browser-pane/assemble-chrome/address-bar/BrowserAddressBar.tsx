import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from 'react'
import { Globe } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { DEFAULT_SEARCH_ENGINE } from '#shared/browser/navigation/browser-url'
import type { SearchEngine } from '#shared/browser/navigation/browser-url'
import { withoutLineBreaks } from '#shared/browser/navigation/pasted-url-wrapping'
import type { BrowserPageDocLocation } from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserAddressBarSuggestionValue,
  buildBrowserAddressBarSuggestions,
  findBrowserAddressBarSuggestionIndex,
  type BrowserAddressBarSuggestion
} from './browser-address-bar-suggestions'
import { useBrowserAddressBarInlineCompletion } from './use-browser-address-bar-inline-completion'
import { useBrowserAddressBarSwitchToTab } from './use-browser-address-bar-switch-to-tab'
import { useBrowserAddressBarEditHandoff } from './use-browser-address-bar-edit-handoff'
import { useBrowserAddressBarOverlay } from './browser-address-bar-expansion'
import {
  blurFocusedWebview,
  useBrowserAddressBarClickSelect
} from './use-browser-address-bar-click-select'
import { useBrowserAddressBarDismissal } from './use-browser-address-bar-dismissal'
import { useBrowserAddressBarEscape } from './use-browser-address-bar-escape'
import { useBrowserAddressBarSuggestionPreview } from './use-browser-address-bar-suggestion-preview'
import { useRemoveSuggestionRow } from './use-browser-address-bar-row-removal'
import { useBrowserAddressBarKeyDown } from './use-browser-address-bar-keydown'
import type { BrowserAddressBarEditSessionBinding } from './use-browser-address-bar-edit-session'
import BrowserAddressBarSuggestionList from './BrowserAddressBarSuggestionList'
import { BrowserLoadProgress } from './browser-load-progress'
import { getBrowserPageAddress, toDisplayUrl } from '../../describe-page/browser-page-url-display'
import BrowserHistoryDialog from '../../history/BrowserHistoryDialog'
import { clearTimerRef, useClearTimersOnFormUnmount } from './use-browser-address-bar-close-timers'
import { splitUnfocusedBrowserAddress } from './browser-address-display'

type BrowserAddressBarProps = {
  /** The page this bar edits; its worktree's other open pages are offered as "Switch to tab". */
  pageId: string
  value: string
  /** What Escape reverts an edit to; the page's own address when omitted. */
  committedValue?: string
  /** Where the last Escape goes once nothing is left to undo; the page itself by default. */
  onLeave?: () => void
  onChange: (value: string) => void
  onSubmit: () => boolean | void
  onNavigate: (url: string) => boolean | void
  /** Selecting a previewed-document suggestion; without it those rows fall back to onNavigate. */
  onOpenWorkspaceDoc?: (docLocation: BrowserPageDocLocation) => void
  /** Suppress dropdown rows and inline completion for queries handled outside web navigation. */
  suppressSuggestionsForQuery?: (query: string) => boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  dismissSuggestionsRef?: React.MutableRefObject<(() => void) | null>
  /** Carry a live edit across pane replacement for the same page; omit on panes that never remount. */
  editSession?: BrowserAddressBarEditSessionBinding | null
  /** Replaces the leading globe (e.g. the SSH egress indicator). */
  leadingIcon?: React.ReactNode
  /** Page-state chips at the field's end; hidden while suggestions are open so typing gets the room. */
  trailing?: React.ReactNode
  loading?: boolean
  /** Page loading alone when the progress indicator also covers host setup. */
  navigationPending?: boolean
  loadFailed?: boolean
  addressRejected?: boolean
}

export default function BrowserAddressBar({
  pageId,
  value,
  committedValue,
  onLeave,
  onChange,
  onSubmit,
  onNavigate: navigateToUrl,
  onOpenWorkspaceDoc,
  suppressSuggestionsForQuery,
  inputRef,
  dismissSuggestionsRef,
  editSession,
  leadingIcon,
  trailing,
  loading = false,
  navigationPending = loading,
  loadFailed = false,
  addressRejected = false
}: BrowserAddressBarProps): React.ReactElement {
  const t = useTranslate()
  const [focused, setFocused] = useState(false)
  const [open, setOpen] = useState(false)
  const [selectedValueOverride, setSelectedValueOverride] = useState<string | null>(null)
  const prePreviewValueRef = useRef<string | null>(null)
  // Hovering moves the highlight but not the previewed row, which Enter opens.
  const previewedValueRef = useRef<string | null>(null)
  // Match suggestions against the typed query while the input previews a full URL.
  const autocompleteQuery = prePreviewValueRef.current ?? value
  const browserUrlHistory = useAppStoreKey('browserUrlHistory')
  const workspaceDocHistory = useAppStoreKey('workspaceDocHistory')
  const browserDefaultSearchEngine = useAppStoreKey('browserDefaultSearchEngine')
  const browserKagiSessionLink = useAppStoreKey('browserKagiSessionLink')
  const pageAddress = useAppStoreKey('browserPagesByWorkspace', (browserPagesByWorkspace) => {
    const page = findPage(browserPagesByWorkspace, pageId)
    return page ? toDisplayUrl(getBrowserPageAddress(page)) : ''
  })
  const committedAddress = committedValue ?? pageAddress
  // Undefined starts a focus session. Null protects a draft through focus retries.
  const addressAtFocusRef = useRef<string | null | undefined>(undefined)
  // Keep the last idle page for deferred focusin, or the query while suggestions close.
  const blurredAddressRef = useRef<string | null>(committedAddress)
  /** The user switched to another app and comes back to this field. */
  const awayRef = useRef(false)
  const closingRef = useRef(false)
  const addressBarClickSelect = useBrowserAddressBarClickSelect()
  const openedAtRef = useRef(0)
  const blurCloseTimerRef = useRef<number | null>(null)
  const closingResetTimerRef = useRef<number | null>(null)
  const setAddressBarFormRef = useClearTimersOnFormUnmount(blurCloseTimerRef, closingResetTimerRef)
  const slotRef = useRef<HTMLDivElement | null>(null)
  const overlay = useBrowserAddressBarOverlay(slotRef, open)

  const searchEngine: SearchEngine = browserDefaultSearchEngine ?? DEFAULT_SEARCH_ENGINE

  const buildSuggestions = useCallback(
    (query: string, inline: true | string | null) => {
      if (suppressSuggestionsForQuery?.(query)) {
        return []
      }
      return buildBrowserAddressBarSuggestions({
        browserUrlHistory,
        workspaceDocHistory,
        kagiSessionLink: browserKagiSessionLink,
        searchEngine,
        value: query,
        inline
      })
    },
    [
      browserUrlHistory,
      workspaceDocHistory,
      searchEngine,
      browserKagiSessionLink,
      suppressSuggestionsForQuery
    ]
  )
  const { inlineText, completeTyping, clearInline, showInline, acceptOnCaretMove } =
    useBrowserAddressBarInlineCompletion({ inputRef, value, buildSuggestions, prePreviewValueRef })
  useBrowserAddressBarEditHandoff({
    editSession,
    inputRef,
    addressAtFocusRef,
    prePreviewValueRef,
    previewedValueRef,
    openedAtRef,
    setSelectedValueOverride,
    setOpen,
    live: { value, open, inlineShown: inlineText !== null && value === inlineText }
  })
  const suggestions = useMemo(
    () => (open ? buildSuggestions(autocompleteQuery, inlineText) : []),
    [open, buildSuggestions, autocompleteQuery, inlineText]
  )

  const { clearSuggestionPreview, selectSuggestionAtIndex, restoreTypedQuery } =
    useBrowserAddressBarSuggestionPreview({
      prePreviewValueRef,
      previewedValueRef,
      autocompleteQuery,
      suggestions,
      setSelectedValueOverride,
      onChange,
      clearInline,
      showInline
    })

  const dismissSuggestions = useCallback((): void => {
    clearTimerRef(blurCloseTimerRef)
    restoreTypedQuery()
    setOpen(false)
  }, [restoreTypedQuery])

  const removeSuggestion = useRemoveSuggestionRow(restoreTypedQuery)
  const onNavigate = useCallback(
    (url: string) => {
      if (navigateToUrl(url)) {
        addressAtFocusRef.current = committedAddress
      }
    },
    [committedAddress, navigateToUrl]
  )

  const switchToTab = useBrowserAddressBarSwitchToTab({
    pageId,
    open,
    dismissSuggestions,
    onChange,
    onNavigate
  })

  const { handleEscapeKeyDown, noteTyped } = useBrowserAddressBarEscape({
    pageId,
    inputRef,
    value,
    addressAtFocusRef,
    committedValue: committedAddress,
    open: open && !suppressSuggestionsForQuery?.(autocompleteQuery),
    previewing:
      prePreviewValueRef.current !== null && !(inlineText !== null && value === inlineText),
    restoreTypedQuery: () => {
      // Why: like Chrome's revert of an arrowed row, the row's Switch to tab button lets go too.
      switchToTab.clearFocus()
      restoreTypedQuery()
    },
    closeSuggestions: dismissSuggestions,
    onChange,
    onLeave
  })
  // Why nothing for an empty bar: row 0 always shows what Enter does, and there Enter does nothing.
  const overrideIndex = findBrowserAddressBarSuggestionIndex(suggestions, selectedValueOverride)
  const selectedIndex = overrideIndex >= 0 || autocompleteQuery.trim() === '' ? overrideIndex : 0
  const selectedRow = suggestions[selectedIndex]
  const selectedValue = selectedRow ? browserAddressBarSuggestionValue(selectedRow) : ''
  const switchFocused = switchToTab.focusedUrl === selectedValue
  const rejected =
    (addressRejected || loadFailed) && !navigationPending && autocompleteQuery !== committedAddress
  useEffect(() => {
    if (rejected && addressAtFocusRef.current === committedAddress) {
      addressAtFocusRef.current = null
    }
    const closing = open && (prePreviewValueRef.current !== null || value === committedAddress)
    // Leaving the window also blurs the bar but keeps it as the active element.
    if (focused || closing || document.activeElement === inputRef.current) {
      return
    }
    const addressAtFocus = addressAtFocusRef.current
    // A submitted URL can land back on the original page. Keep it until navigation settles.
    if (navigationPending && addressAtFocus === committedAddress) {
      return
    }
    const followPage =
      addressAtFocus !== null &&
      (addressAtFocus !== undefined || blurredAddressRef.current !== committedAddress)
    blurredAddressRef.current = followPage ? value : committedAddress
    addressAtFocusRef.current = undefined
    if (followPage && value !== committedAddress) {
      onChange(committedAddress)
    }
  }, [committedAddress, focused, inputRef, navigationPending, onChange, open, rejected, value])

  const handleFocus = useCallback(() => {
    setFocused(true)
    // The page can replace the query before the delayed suggestion dismissal.
    const sameQuery = blurredAddressRef.current === autocompleteQuery
    const onPage = autocompleteQuery === committedAddress
    if (addressAtFocusRef.current === undefined) {
      addressAtFocusRef.current = onPage || sameQuery ? autocompleteQuery : null
    } else if (blurredAddressRef.current !== null && !sameQuery && onPage) {
      addressAtFocusRef.current = committedAddress
    }
    blurredAddressRef.current = null
    if (closingRef.current) {
      return
    }
    clearTimerRef(blurCloseTimerRef)
    // Back from another app the caret stays: a selection would let the next key replace what was typed.
    if (!awayRef.current) {
      inputRef.current?.select()
    }
    awayRef.current = false
    openedAtRef.current = Date.now()
    // Why: an empty bar is a blank tab, whose New Tab page already lists what the dropdown would.
    if (value !== '') {
      setOpen(true)
    }
  }, [autocompleteQuery, committedAddress, inputRef, value])

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      runOnFieldLeave(
        event.currentTarget,
        () => {
          awayRef.current = false
        },
        () => {
          awayRef.current = true
        }
      )
      blurredAddressRef.current = autocompleteQuery
      setFocused(false)
      // Delay close for suggestion clicks and allow focus retries to settle; their transient blurs must not dismiss the list.
      const grace = Date.now() - openedAtRef.current < 400
      clearTimerRef(blurCloseTimerRef)
      blurCloseTimerRef.current = window.setTimeout(() => {
        blurCloseTimerRef.current = null
        if (grace && inputRef.current && document.activeElement === inputRef.current) {
          return
        }
        restoreTypedQuery()
        setOpen(false)
      }, 200)
    },
    [autocompleteQuery, inputRef, restoreTypedQuery]
  )

  const handleSelect = useCallback(
    ({ url, docLocation }: BrowserAddressBarSuggestion) => {
      closingRef.current = true
      addressAtFocusRef.current = null
      setOpen(false)
      clearSuggestionPreview()
      noteTyped(null)
      inputRef.current?.blur()
      if (docLocation && onOpenWorkspaceDoc) {
        onOpenWorkspaceDoc(docLocation)
      } else {
        onNavigate(url)
      }
      clearTimerRef(closingResetTimerRef)
      closingResetTimerRef.current = window.setTimeout(() => {
        closingResetTimerRef.current = null
        closingRef.current = false
      }, 100)
    },
    [clearSuggestionPreview, inputRef, noteTyped, onNavigate, onOpenWorkspaceDoc]
  )

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>): void => {
    const pasted = event.clipboardData.getData('text/plain')
    // The field itself would turn each line break into a space.
    if (/[\r\n]/.test(pasted)) {
      event.preventDefault()
      // Inserted as typing, so Undo takes it back, but like any paste it isn't completed.
      document.execCommand('insertText', false, withoutLineBreaks(pasted))
      restoreTypedQuery()
    }
  }

  const submitTypedValue = useCallback((): void => {
    // Why: like Chrome, Enter on an empty bar does nothing rather than blanking the page.
    if (value.trim() === '') {
      return
    }
    setOpen(false)
    clearSuggestionPreview()
    noteTyped(null)
    addressAtFocusRef.current = onSubmit() ? committedAddress : null
  }, [clearSuggestionPreview, committedAddress, noteTyped, onSubmit, value])

  const handleKeyDown = useBrowserAddressBarKeyDown({
    open,
    suggestions,
    selectedIndex,
    switchFocused,
    prePreviewValueRef,
    previewedValueRef,
    handleEscapeKeyDown,
    removeSuggestion,
    handleTabKey: switchToTab.handleTabKey,
    switchToTab: switchToTab.switchToTab,
    selectDocument: onOpenWorkspaceDoc ? handleSelect : undefined,
    submitTypedValue,
    selectSuggestionAtIndex,
    restoreTypedQuery
  })

  useBrowserAddressBarDismissal(open, dismissSuggestions)

  useEffect(() => {
    if (!dismissSuggestionsRef) {
      return
    }
    dismissSuggestionsRef.current = dismissSuggestions
    return () => {
      dismissSuggestionsRef.current = null
    }
  }, [dismissSuggestions, dismissSuggestionsRef])

  const addressBarLabel = t(
    'auto.components.browser.pane.browser.address.bar.placeholder',
    'Search or enter URL'
  )
  const unfocusedAddress = !focused && !open ? splitUnfocusedBrowserAddress(value) : null
  const suggestionsVisible = open && suggestions.length > 0

  return (
    // Keep the globe clickable when squeezed and stretch to the toolbar’s fixed slot height.
    <div ref={slotRef} className="flex min-w-11 flex-1 items-stretch">
      <Popover
        modal={false}
        open={open}
        onOpenChange={(next) => {
          // Ignore outside-dismiss during focus retries while the input still owns focus; handlers may still close directly.
          if (!next && inputRef.current && document.activeElement === inputRef.current) {
            return
          }
          if (!next) {
            restoreTypedQuery()
          }
          setOpen(next)
        }}
      >
        {/* Anchor without PopoverTrigger so <form> does not carry button/dialog-trigger semantics or toggle closed on click. */}
        <PopoverAnchor asChild>
          <form
            ref={setAddressBarFormRef}
            data-orca-browser-address-bar-overlay={overlay ? 'true' : undefined}
            className={cn(
              'flex items-center gap-1.5 rounded-lg border border-transparent px-2 transition-colors focus-within:border-border',
              // Position against the toolbar row so the overlay spans it, not the squeezed slot.
              overlay
                ? 'absolute inset-x-2 top-1/2 z-30 h-8 -translate-y-1/2 bg-background shadow-[0_10px_24px_rgba(0,0,0,0.18)]'
                : 'relative min-w-0 flex-1 bg-toolbar-field'
            )}
            // Focus on press when clicking padding or the leading icon so a focused guest yields immediately.
            onMouseDown={(event) => {
              if (event.target !== inputRef.current) {
                event.preventDefault()
                blurFocusedWebview()
                inputRef.current?.focus()
              }
            }}
            // Forward padding clicks when the squeezed input has zero width.
            onClick={() => inputRef.current?.focus()}
            onSubmit={(event) => {
              event.preventDefault()
              submitTypedValue()
            }}
          >
            {leadingIcon ?? <Globe className="size-3.5 shrink-0 text-muted-foreground" />}
            <div className="relative flex min-w-0 flex-1 items-center">
              <div
                className={cn('flex min-w-0 flex-1 items-center', unfocusedAddress && 'opacity-0')}
              >
                <Input
                  ref={inputRef}
                  value={value}
                  placeholder={addressBarLabel}
                  aria-label={addressBarLabel}
                  onFocus={handleFocus}
                  onMouseDown={addressBarClickSelect.onMouseDown}
                  onClick={addressBarClickSelect.onClick}
                  onBlur={handleBlur}
                  onKeyDown={handleKeyDown}
                  onSelect={acceptOnCaretMove}
                  onPaste={handlePaste}
                  data-orca-browser-address-bar="true"
                  surface="embedded"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  onChange={(event) => {
                    const nextValue = event.target.value
                    addressAtFocusRef.current = null
                    // Typing resets previews and stale row focus so changed queries or Cmd+A/Delete cannot restore an old suggestion.
                    prePreviewValueRef.current = null
                    previewedValueRef.current = null
                    setSelectedValueOverride(null)
                    switchToTab.clearFocus()
                    // Why: like Chrome, typing after Escape brings the suggestions back.
                    setOpen(true)
                    const completed = completeTyping(event, nextValue)
                    if (completed !== null) {
                      prePreviewValueRef.current = nextValue
                    }
                    noteTyped(nextValue)
                    onChange(completed ?? nextValue)
                  }}
                  role="combobox"
                  aria-expanded={suggestionsVisible}
                  aria-controls="browser-history-listbox"
                  aria-autocomplete="list"
                />
              </div>
              {unfocusedAddress ? (
                <span
                  aria-hidden
                  data-orca-browser-address-display="true"
                  className="pointer-events-none absolute inset-0 flex items-center text-sm select-none"
                >
                  <span className="truncate">
                    <span className="text-foreground">{unfocusedAddress.host}</span>
                    {unfocusedAddress.rest ? (
                      <span className="text-muted-foreground">{unfocusedAddress.rest}</span>
                    ) : null}
                  </span>
                </span>
              ) : null}
            </div>
            {trailing && !open ? (
              // Why: the form focuses its input on any press/click inside it.
              <span
                className="flex shrink-0 items-center gap-0.5"
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
              >
                {trailing}
              </span>
            ) : null}
            <BrowserLoadProgress loading={loading} failed={loadFailed} />
          </form>
        </PopoverAnchor>
        {suggestionsVisible && (
          <PopoverContent
            align="start"
            sideOffset={4}
            className="w-[var(--radix-popover-trigger-width)] p-0"
            onOpenAutoFocus={(e) => {
              // Suggestions must leave focus in the input while the user types.
              e.preventDefault()
            }}
          >
            <BrowserAddressBarSuggestionList
              suggestions={suggestions}
              selectedValue={selectedValue}
              onSelectedValueChange={setSelectedValueOverride}
              onSelect={handleSelect}
              hasSwitchTarget={switchToTab.hasSwitchTarget}
              switchFocusedUrl={switchFocused ? selectedValue : null}
              onSwitchToTab={switchToTab.switchToTab}
              onRemove={removeSuggestion}
            />
          </PopoverContent>
        )}
      </Popover>
      <BrowserHistoryDialog
        pageId={pageId}
        onNavigate={onNavigate}
        onOpenWorkspaceDoc={onOpenWorkspaceDoc}
      />
    </div>
  )
}
