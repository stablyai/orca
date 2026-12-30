import { cookieImportSite } from '../../../../../shared/browser/cookies/cookie-import-sites'

/** The site a page's cookie import can be limited to; null for blank, file and internal pages. */
export function browserCookieImportPageSite(url: string | null | undefined): string | null {
  if (!url) {
    return null
  }
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? cookieImportSite(parsed.hostname)
      : null
  } catch {
    return null
  }
}
