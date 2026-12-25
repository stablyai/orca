import type { BrowserSignInImportSource } from '../../shared/browser/cookies/browser-sign-in-import-offer'

export type SiteCookieSource = BrowserSignInImportSource & {
  /** When the profile last wrote a cookie Orca could import for the site, in ms since the epoch. */
  newestCookieAt: number
}

/** `source` is null when no profile has importable cookies for the site. */
export type SiteCookieSourceRead = { source: SiteCookieSource | null }

export function siteCookieSourceReadFailure(): SiteCookieSourceRead {
  return { source: null }
}

export function parseSiteCookieSourceRead(value: unknown): SiteCookieSourceRead | null {
  if (!value || typeof value !== 'object' || !('source' in value)) {
    return null
  }
  const source: unknown = value.source
  if (source === null) {
    return { source: null }
  }
  if (
    source &&
    typeof source === 'object' &&
    'browserFamily' in source &&
    typeof source.browserFamily === 'string' &&
    'browserLabel' in source &&
    typeof source.browserLabel === 'string' &&
    'profileDirectory' in source &&
    typeof source.profileDirectory === 'string' &&
    'profileName' in source &&
    typeof source.profileName === 'string' &&
    'newestCookieAt' in source &&
    typeof source.newestCookieAt === 'number' &&
    Number.isFinite(source.newestCookieAt)
  ) {
    return {
      source: {
        browserFamily: source.browserFamily,
        browserLabel: source.browserLabel,
        profileDirectory: source.profileDirectory,
        profileName: source.profileName,
        newestCookieAt: source.newestCookieAt
      }
    }
  }
  return null
}
