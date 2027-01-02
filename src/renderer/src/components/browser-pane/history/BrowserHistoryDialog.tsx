import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useCallback, useDeferredValue, useMemo, useRef, useState } from 'react'
import { FileText, Trash2 } from 'lucide-react'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { Button } from '@/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { FooterKeyHint } from '@/components/ui/footer-key-hint'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { returnFocusFromBody, typingFocusTarget } from '@/components/languages/focus-return'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { getWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import type { BrowserPageDocLocation } from '#shared/browser/workspaces/browser-workspace-types'
import { startOfLocalDay } from '#shared/automations/scheduling/automation-cron-occurrence'
import { formatKeybinding } from '#shared/keybindings/formatting'
import type { RemovedBrowserHistory } from '#shared/workspace-session/browser-history-edit'
import {
  listBrowserHistoryRecents,
  type BrowserAddressBarSuggestion
} from '../assemble-chrome/address-bar/browser-address-bar-suggestions'
import BrowserHistoryRowRemoveButton from './BrowserHistoryRowRemoveButton'
import { isRemoveRowShortcut, useRemoveHistoryRow } from './browser-history-row-removal'
import {
  browserHistoryClearSince,
  browserHistoryRowKey,
  filterBrowserHistoryRows,
  groupBrowserHistoryRowsByDay,
  type BrowserHistoryClearRange
} from './browser-history-view-rows'
import { appStoreActions } from '@/store/actions'

type BrowserHistoryDialogProps = {
  pageId: string
  onNavigate: (url: string) => void
  onOpenWorkspaceDoc?: (docLocation: BrowserPageDocLocation) => void
}

/** Rendered by every address bar; only the page the history view was opened for shows it. */
export default function BrowserHistoryDialog(
  props: BrowserHistoryDialogProps
): React.JSX.Element | null {
  const open = useAppStoreKey('browserHistoryPageId', (id) => id === props.pageId)
  return open ? <BrowserHistoryDialogContent {...props} /> : null
}

// Why cached per locale: the UI language can change while the app runs.
let historyFormats: {
  locale: string
  dateFormat: Intl.DateTimeFormat
  timeFormat: Intl.DateTimeFormat
} | null = null

function getHistoryFormats(
  intlLocale: string = getIntlLocale()
): NonNullable<typeof historyFormats> {
  const locale = intlLocale
  if (historyFormats?.locale !== locale) {
    historyFormats = {
      locale,
      dateFormat: new Intl.DateTimeFormat(locale, { dateStyle: 'full' }),
      timeFormat: new Intl.DateTimeFormat(locale, { timeStyle: 'short' })
    }
  }
  return historyFormats
}

function formatDayHeading(
  startsAt: number,
  now: number,
  dateFormat: Intl.DateTimeFormat,
  t: Translate = translate
): string {
  const today = startOfLocalDay(now)
  if (startsAt === today) {
    return t('browser.history.today', 'Today')
  }
  if (startsAt === startOfLocalDay(today - 1)) {
    return t('browser.history.yesterday', 'Yesterday')
  }
  return dateFormat.format(startsAt)
}

const CLEAR_RANGES: readonly BrowserHistoryClearRange[] = ['hour', 'today', 'all']
const INITIAL_VISIBLE_HISTORY_ROWS = 150
const HISTORY_ROWS_PAGE_SIZE = 200

function clearRangeLabel(range: BrowserHistoryClearRange, t: Translate = translate): string {
  if (range === 'hour') {
    return t('browser.history.clearLastHour', 'Last hour')
  }
  return range === 'today'
    ? t('browser.history.clearToday', 'Today')
    : t('browser.history.clearAllTime', 'All time')
}

function BrowserHistoryDialogContent({
  pageId,
  onNavigate,
  onOpenWorkspaceDoc
}: BrowserHistoryDialogProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const browserUrlHistory = useAppStoreKey('browserUrlHistory')
  const workspaceDocHistory = useAppStoreKey('workspaceDocHistory')
  const setBrowserHistoryPageId = appStoreActions.setBrowserHistoryPageId
  const clearBrowserHistory = appStoreActions.clearBrowserHistory
  const restoreBrowserHistory = appStoreActions.restoreBrowserHistory
  const removeHistoryRow = useRemoveHistoryRow()
  const [query, setQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_HISTORY_ROWS)
  // Why in the footer and not a toast: the modal overlay covers the app's toaster.
  const [cleared, setCleared] = useState<RemovedBrowserHistory | null>(null)
  const deferredQuery = useDeferredValue(query)
  const [now] = useState(() => Date.now())
  const recents = useMemo(
    () => listBrowserHistoryRecents(browserUrlHistory, workspaceDocHistory),
    [browserUrlHistory, workspaceDocHistory]
  )
  const rows = useMemo(
    () => filterBrowserHistoryRows(recents, deferredQuery),
    [recents, deferredQuery]
  )
  const visibleRows = useReusedArrayIdentity(
    useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit])
  )
  const remainingCount = rows.length - visibleRows.length
  const days = useMemo(() => groupBrowserHistoryRowsByDay(visibleRows), [visibleRows])
  const { dateFormat, timeFormat } = useMemo(() => getHistoryFormats(intlLocale), [intlLocale])
  const [opener] = useState(typingFocusTarget)
  // The address bar selects all of its text on focus, so the next key would replace a half-typed address.
  const [openerSelection] = useState(() =>
    // Number fields have no selection to keep.
    opener instanceof HTMLInputElement && opener.selectionStart !== null
      ? ([
          opener.selectionStart,
          opener.selectionEnd,
          opener.selectionDirection ?? undefined
        ] as const)
      : null
  )
  const openedRowRef = useRef(false)
  const close = useCallback(() => setBrowserHistoryPageId(null), [setBrowserHistoryPageId])

  const openRow = useCallback(
    (row: BrowserAddressBarSuggestion): void => {
      openedRowRef.current = true
      close()
      if (row.docLocation && onOpenWorkspaceDoc) {
        onOpenWorkspaceDoc(row.docLocation)
      } else {
        onNavigate(row.url)
      }
    },
    [close, onNavigate, onOpenWorkspaceDoc]
  )

  const clear = (range: BrowserHistoryClearRange): void => {
    const removed = clearBrowserHistory(browserHistoryClearSince(range))
    // A range can have matches only in another window.
    if (
      removed.browserUrlHistory.length === 0 &&
      removed.workspaceDocHistory.length === 0 &&
      getWindowOwnershipSnapshot().claims.length === 0
    ) {
      return
    }
    setCleared(removed)
  }

  const hasHistory = browserUrlHistory.length > 0 || workspaceDocHistory.length > 0
  return (
    <CommandDialog
      open
      onOpenChange={(next) => !next && close()}
      shouldFilter={false}
      onCloseAutoFocus={(event) => {
        if (!openedRowRef.current && opener) {
          returnFocusFromBody(opener)
          if (
            openerSelection &&
            opener instanceof HTMLInputElement &&
            document.activeElement === opener
          ) {
            opener.setSelectionRange(...openerSelection)
          }
          return
        }
        // Request page focus after dialog teardown so its focus trap cannot pull it back.
        event.preventDefault()
        requestBrowserFocus({ pageId, target: 'webview' })
      }}
      title={t('browser.history.title', 'History')}
      description={t('browser.history.description', 'Search and manage browsing history')}
      contentClassName="top-[min(10%,4rem)] w-[720px] max-w-[96vw] overflow-hidden"
      commandProps={{
        loop: true,
        className: 'jump-palette-command bg-transparent',
        onKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) => {
          if (!isRemoveRowShortcut(event)) {
            return
          }
          // Why read from cmdk: tracking its selection in state would re-render every row per hover.
          const selectedKey = event.currentTarget
            .querySelector('[cmdk-item][data-selected="true"]')
            ?.getAttribute('data-value')
          const selected = rows.find((row) => browserHistoryRowKey(row) === selectedKey)
          if (selected) {
            event.preventDefault()
            event.stopPropagation()
            removeHistoryRow(selected)
          }
        }
      }}
    >
      <CommandInput
        placeholder={t('browser.history.search', 'Search history')}
        value={query}
        onValueChange={(next) => {
          setQuery(next)
          setVisibleLimit(INITIAL_VISIBLE_HISTORY_ROWS)
        }}
        className="h-11 min-w-0 flex-1"
      />
      <CommandList className="max-h-[min(560px,calc(100vh-14rem))]">
        <CommandEmpty>
          {hasHistory
            ? t('browser.history.noMatches', 'No pages match your search')
            : t('browser.history.empty', 'Pages you visit will show up here')}
        </CommandEmpty>
        {days.map((day) => (
          <CommandGroup
            key={day.startsAt}
            heading={formatDayHeading(day.startsAt, now, dateFormat, t)}
          >
            {day.rows.map((row) => {
              const key = browserHistoryRowKey(row)
              return (
                <CommandItem
                  key={key}
                  value={key}
                  onSelect={() => openRow(row)}
                  className="cursor-pointer"
                >
                  {row.docLocation ? (
                    <FileText className="size-3.5 text-muted-foreground" />
                  ) : (
                    <BrowserFavicon
                      faviconUrl={row.faviconUrl}
                      className="size-3.5"
                      fallbackClassName="text-muted-foreground"
                    />
                  )}
                  <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="truncate text-[13px] text-foreground">
                      {row.title || row.url}
                    </span>
                    <span className="min-w-0 shrink-[2] truncate text-xs text-muted-foreground">
                      {row.subtitle}
                    </span>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {timeFormat.format(row.lastVisitedAt)}
                  </span>
                  <BrowserHistoryRowRemoveButton onRemove={() => removeHistoryRow(row)} />
                </CommandItem>
              )
            })}
          </CommandGroup>
        ))}
        {remainingCount > 0 ? (
          <div className="flex justify-center py-2">
            <Button
              variant="ghost"
              size="xs"
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.stopPropagation()
                }
              }}
              onClick={(event) => {
                if (remainingCount <= HISTORY_ROWS_PAGE_SIZE) {
                  event.currentTarget
                    .closest('[cmdk-root]')
                    ?.querySelector<HTMLInputElement>('[cmdk-input]')
                    ?.focus()
                }
                setVisibleLimit((limit) => limit + HISTORY_ROWS_PAGE_SIZE)
              }}
            >
              {t('browser.history.showMore', 'Show more ({{count}} remaining)', {
                count: remainingCount
              })}
            </Button>
          </div>
        ) : null}
      </CommandList>
      <div
        className="flex items-center justify-between border-t border-border/60 px-3.5 py-2 text-2xs text-muted-foreground"
        // Keep footer keys away from cmdk row navigation; Tab still reaches the dialog focus loop.
        onKeyDown={(event) => event.key !== 'Tab' && event.stopPropagation()}
      >
        {cleared ? (
          <div className="flex items-center gap-2">
            <span>{t('browser.history.cleared', 'Cleared browsing history')}</span>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                restoreBrowserHistory(cleared)
                setCleared(null)
              }}
            >
              {t('browser.newTab.undo', 'Undo')}
            </Button>
          </div>
        ) : (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs" disabled={!hasHistory}>
                <Trash2 />
                {t('browser.history.clear', 'Clear history')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top">
              <DropdownMenuLabel>
                {t('browser.history.clearRange', 'Clear history from')}
              </DropdownMenuLabel>
              {CLEAR_RANGES.map((range) => (
                <DropdownMenuItem key={range} onSelect={() => clear(range)}>
                  {clearRangeLabel(range, t)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="flex items-center gap-2">
          <FooterKeyHint>{t('browser.history.enterKey', 'Enter')}</FooterKeyHint>
          <span>{t('browser.history.open', 'Open')}</span>
          <FooterKeyHint>
            {formatKeybinding('Shift+Delete', getShortcutPlatform()).join(' ')}
          </FooterKeyHint>
          <span>{t('browser.history.removeShort', 'Remove')}</span>
          <FooterKeyHint>{t('browser.history.escKey', 'Esc')}</FooterKeyHint>
          <span>{t('browser.history.close', 'Close')}</span>
        </div>
      </div>
    </CommandDialog>
  )
}
