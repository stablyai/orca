import { useCallback, useState } from 'react'

/** Which sites' cookies an import reads: every site, the page's own site, or ticked sites. */
export type BrowserCookieImportSiteScope =
  | { mode: 'all' }
  | { mode: 'page' }
  | { mode: 'chosen'; sites: string[] }

// A page's import remembers "only this site" across pages, as the source profile is remembered.
const PAGE_SITE_SCOPE_KEY = 'orca.browser.cookieImport.onlyPageSite'

function initialScope(pageSite: string | null): BrowserCookieImportSiteScope {
  try {
    if (pageSite && window.localStorage.getItem(PAGE_SITE_SCOPE_KEY) === '1') {
      return { mode: 'page' }
    }
  } catch {}
  return { mode: 'all' }
}

export function rememberBrowserCookieImportPageSiteScope(onlyPageSite: boolean): void {
  try {
    window.localStorage.setItem(PAGE_SITE_SCOPE_KEY, onlyPageSite ? '1' : '0')
  } catch {}
}

/** Ticks come from one source's site list, so another source starts again from the page site. */
function scopeForNewSource(
  scope: BrowserCookieImportSiteScope,
  pageSite: string | null
): BrowserCookieImportSiteScope {
  return scope.mode === 'chosen' ? { mode: 'chosen', sites: pageSite ? [pageSite] : [] } : scope
}

export type BrowserCookieImportSiteScopeState = ReturnType<typeof useBrowserCookieImportSiteScope>

/** The import dialog's site scope; `sourceKey` names the source whose sites can be ticked. */
export function useBrowserCookieImportSiteScope(
  readPageSite: (() => string | null) | undefined,
  sourceKey: string | null
) {
  // Fixed at open: a redirect behind the dialog must not change which site "only this site" means.
  const [pageSite] = useState(() => readPageSite?.() ?? null)
  const [state, setState] = useState(() => ({
    sourceKey,
    scope: initialScope(pageSite),
    listReady: false
  }))
  let { scope, listReady } = state
  if (state.sourceKey !== sourceKey) {
    // Reset during render so stale ticks never reach an import before the new source's list loads.
    scope = scopeForNewSource(scope, pageSite)
    listReady = false
    setState({ sourceKey, scope, listReady })
  }
  // Stable, so the site list's load effect doesn't rerun on every render.
  const markListLoading = useCallback(
    () => setState((prev) => (prev.listReady ? { ...prev, listReady: false } : prev)),
    []
  )
  const keepChosenIn = useCallback(
    (available: ReadonlySet<string>) =>
      setState((prev) => {
        if (prev.scope.mode !== 'chosen') {
          return prev
        }
        const sites = prev.scope.sites.some((site) => !available.has(site))
          ? prev.scope.sites.filter((s) => available.has(s))
          : prev.scope.sites
        return prev.listReady && sites === prev.scope.sites
          ? prev
          : { ...prev, listReady: true, scope: { mode: 'chosen', sites } }
      }),
    []
  )
  return {
    pageSite,
    scope,
    setScope: (next: BrowserCookieImportSiteScope) =>
      setState((prev) => ({
        sourceKey,
        scope: next,
        listReady: next.mode === 'chosen' && prev.scope.mode === 'chosen' ? prev.listReady : false
      })),
    markListLoading,
    /** Drops ticks the source has no cookies for, so the count matches what can import. */
    keepChosenIn,
    /** Undefined imports every site; an empty list (nothing ticked or still loading) disables Import. */
    sites: (cookies: boolean): string[] | undefined => {
      if (!cookies || scope.mode === 'all') {
        return undefined
      }
      if (scope.mode === 'page') {
        return pageSite ? [pageSite] : []
      }
      return listReady ? scope.sites : []
    }
  }
}
