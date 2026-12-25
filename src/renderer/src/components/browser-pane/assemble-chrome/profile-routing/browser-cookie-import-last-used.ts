import type { BrowserCookieImportSource } from './browser-cookie-import-picker-rows'

// Every page imports this desktop's browsers, so one remembered source serves them all.
const LAST_USED_KEY = 'orca.browser.cookieImport.lastUsedSource'

export function rememberBrowserCookieImportLastUsed(source: BrowserCookieImportSource): void {
  try {
    window.localStorage.setItem(
      LAST_USED_KEY,
      JSON.stringify({ family: source.family, profile: source.profile })
    )
  } catch {}
}
