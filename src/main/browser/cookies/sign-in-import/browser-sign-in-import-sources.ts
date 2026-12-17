import type { SiteCookieSource } from '../../../foreign-sqlite-readers/browser-site-cookie-source-result'
import { isDeviceRestricted } from '../../../../shared/orca-profiles/managed-device-policy'
import { readForeignBrowserSiteCookieSource } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'

const CACHE_TTL_MS = 2 * 60_000
const CACHE_LIMIT = 100

const cache = new Map<string, { at: number; result: Promise<SiteCookieSource | null> }>()

/** The browser profile on this computer that most recently wrote cookies for the site, if any. */
export function findSiteCookieSource(site: string): Promise<SiteCookieSource | null> {
  if (isDeviceRestricted('disableBrowserDataImport')) {
    return Promise.resolve(null)
  }
  const cached = cache.get(site)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.result
  }
  // The worker detects browsers and copies each cookie database; Electron main does neither.
  const result = readForeignBrowserSiteCookieSource(site, Date.now()).then(
    (read) => {
      if (!read && cache.get(site)?.result === result) {
        // A worker that couldn't answer says nothing about the site; ask again next time.
        cache.delete(site)
      }
      return read?.source ?? null
    },
    () => null
  )
  cache.delete(site)
  cache.set(site, { at: Date.now(), result })
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value ?? site)
  }
  return result
}

/** After an import the source's answer is stale for this site. */
export function forgetSiteCookieSource(site: string): void {
  cache.delete(site)
}
