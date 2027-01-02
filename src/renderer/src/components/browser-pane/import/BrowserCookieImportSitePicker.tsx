import { useEffect, useMemo, useState } from 'react'
import {
  rememberBrowserCookieImportPageSiteScope,
  type BrowserCookieImportSiteScopeState
} from './browser-cookie-import-site-scope'
import { Loader2, Search } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { listBrowserCookieImportSourceSites } from '@/lib/browser/cookies/browser-cookie-source-sites'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { BrowserCookieSourceSite } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import { MAX_COOKIE_IMPORT_SITES } from '../../../../../shared/browser/cookies/cookie-import-sites'

type SiteList =
  | { status: 'loading' }
  | { status: 'ready'; sites: BrowserCookieSourceSite[] }
  | { status: 'error'; message: string }

// Rows past this need a search; a long-lived profile can hold thousands of sites.
const MAX_LISTED_SITES = 100

type BrowserCookieImportSitePickerProps = {
  source: { browserFamily: string; profileDirectory: string; browserLabel: string }
  /** The paired server whose own browsers the import reads, from Settings. */
  environmentId: string | null
  siteScope: BrowserCookieImportSiteScopeState
  disabled: boolean
}

/** Under Cookies in the import dialog: every site (default), or only the sites ticked here. */
export function BrowserCookieImportSitePicker({
  source,
  environmentId,
  siteScope,
  disabled
}: BrowserCookieImportSitePickerProps): React.JSX.Element {
  const {
    pageSite,
    scope,
    setScope: onScopeChange,
    markListLoading: onSitesLoading,
    keepChosenIn: onSitesLoaded
  } = siteScope
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [list, setList] = useState<SiteList>({ status: 'loading' })
  const { browserFamily, profileDirectory } = source
  const listing = scope.mode === 'chosen'

  // Read the source's site list only once someone asks to choose; skip while an import is running.
  useEffect(() => {
    if (!listing || disabled) {
      return
    }
    let current = true
    setList({ status: 'loading' })
    onSitesLoading()
    void listBrowserCookieImportSourceSites({
      browserFamily,
      browserProfile: profileDirectory,
      ...(environmentId ? { environmentId } : {})
    })
      .then((result) => {
        if (!current) {
          return
        }
        if (result.ok) {
          setList({ status: 'ready', sites: result.sites })
          onSitesLoaded(new Set(result.sites.map((entry) => entry.site)))
        } else {
          setList({ status: 'error', message: browserCookieImportFailureText(result) })
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setList({
            status: 'error',
            message: readIpcErrorDetail(error) ?? String(error)
          })
        }
      })
    return () => {
      current = false
    }
  }, [
    listing,
    disabled,
    browserFamily,
    profileDirectory,
    environmentId,
    onSitesLoading,
    onSitesLoaded
  ])

  const chosen = useMemo(() => new Set(scope.mode === 'chosen' ? scope.sites : []), [scope])
  const foldedSites = useMemo(
    () =>
      list.status === 'ready'
        ? list.sites.map((entry) => ({ entry, search: foldSearchText(entry.site) }))
        : [],
    [list]
  )
  const searchWords = useMemo(() => toSearchWords(query), [query])
  const matching = useMemo(
    () =>
      searchWords.length > 0
        ? foldedSites
            .filter((row) =>
              searchWords.every((word) => includesComposedSearchText(row.search, word))
            )
            .map((row) => row.entry)
        : foldedSites.map((row) => row.entry),
    [foldedSites, searchWords]
  )
  const firstRows = matching.slice(0, MAX_LISTED_SITES)
  // A tick past the row limit stays listed, so every chosen site can be seen and unticked.
  const visible = [
    ...firstRows,
    ...matching.slice(MAX_LISTED_SITES).filter((entry) => chosen.has(entry.site))
  ]
  const atCap = chosen.size >= MAX_COOKIE_IMPORT_SITES
  const toggle = (site: string, next: boolean): void => {
    const sites = next ? [...chosen, site] : [...chosen].filter((entry) => entry !== site)
    onScopeChange({ mode: 'chosen', sites })
  }

  return (
    <div className="space-y-2 px-3.5 pb-3 pl-10">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">
          {t('browser.import.sites.label', 'Sites')}
        </span>
        <ToggleGroup
          type="single"
          variant="segmented-pill"
          size="xs"
          value={scope.mode}
          disabled={disabled}
          aria-label={t('browser.import.sites.label', 'Sites')}
          onValueChange={(value) => {
            if (value === 'all' || (value === 'page' && pageSite)) {
              if (pageSite) {
                rememberBrowserCookieImportPageSiteScope(value === 'page')
              }
              onScopeChange({ mode: value })
            } else if (value === 'chosen' && scope.mode !== 'chosen') {
              onScopeChange({ mode: 'chosen', sites: pageSite ? [pageSite] : [] })
            }
          }}
        >
          <ToggleGroupItem value="all">
            {t('browser.import.sites.all', 'All sites')}
          </ToggleGroupItem>
          {pageSite ? (
            <ToggleGroupItem value="page" className="max-w-32" title={pageSite}>
              <span className="truncate">{pageSite}</span>
            </ToggleGroupItem>
          ) : null}
          <ToggleGroupItem value="chosen">
            {t('browser.import.sites.chosen', 'Choose…')}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {scope.mode === 'chosen' ? (
        <>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              density="compact"
              inset="leadingIcon"
              value={query}
              disabled={disabled || list.status !== 'ready'}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('browser.import.sites.search', 'Search sites in {{browser}}', {
                browser: source.browserLabel
              })}
              aria-label={t('browser.import.sites.searchLabel', 'Search sites')}
            />
          </div>
          <div
            role="group"
            aria-label={t('browser.import.sites.label', 'Sites')}
            className="max-h-40 space-y-px overflow-y-auto scrollbar-sleek"
            aria-busy={list.status === 'loading'}
          >
            {list.status === 'loading' ? (
              <p
                role="status"
                className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground"
              >
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                {t('browser.import.sites.loading', 'Reading sites…')}
              </p>
            ) : list.status === 'error' ? (
              <p role="alert" className="px-1 py-1 text-xs text-destructive wrap-anywhere">
                {list.message}
              </p>
            ) : visible.length === 0 ? (
              <p className="px-1 py-1 text-xs text-muted-foreground">
                {list.sites.length === 0
                  ? t('browser.import.sites.empty', 'No sites with cookies in {{browser}}', {
                      browser: source.browserLabel
                    })
                  : t('browser.import.sites.noMatches', 'No matching sites')}
              </p>
            ) : (
              visible.map((entry) => {
                const rowDisabled = disabled || (atCap && !chosen.has(entry.site))
                return (
                  <label
                    key={entry.site}
                    className={`flex items-center gap-2 rounded-md px-1 py-1 text-xs ${
                      rowDisabled
                        ? 'cursor-default opacity-60'
                        : 'cursor-pointer hover:bg-accent/40'
                    }`}
                  >
                    <Checkbox
                      size="sm"
                      checked={chosen.has(entry.site)}
                      disabled={rowDisabled}
                      onCheckedChange={(next) => toggle(entry.site, next === true)}
                    />
                    <span className="min-w-0 truncate">{entry.site}</span>
                    <span className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                      <span aria-hidden>{entry.cookies}</span>
                      <span className="sr-only">
                        {t('browser.import.sites.cookieCount', '{{count}} cookies', {
                          count: entry.cookies,
                          defaultValue_one: '{{count}} cookie'
                        })}
                      </span>
                    </span>
                  </label>
                )
              })
            )}
            {matching.length > visible.length ? (
              <p className="px-1 py-1 text-2xs text-muted-foreground">
                {t(
                  'browser.import.sites.truncated',
                  'Showing {{shown}} of {{total}} sites. Search to find more.',
                  { shown: visible.length, total: matching.length }
                )}
              </p>
            ) : null}
          </div>
          <div className="space-y-0.5 text-2xs text-muted-foreground">
            <p role="status">
              {atCap
                ? `${t('browser.import.sites.cap', 'You can choose up to {{max}} sites.', {
                    max: MAX_COOKIE_IMPORT_SITES
                  })} `
                : null}
              {t('browser.import.sites.count', '{{count}} sites chosen.', {
                count: chosen.size,
                defaultValue_one: '{{count}} site chosen.'
              })}
            </p>
            <p>
              {t(
                'browser.import.sites.ssoHint',
                'Sites that sign in through another site, like Google, need that site too.'
              )}
            </p>
          </div>
        </>
      ) : null}
    </div>
  )
}
