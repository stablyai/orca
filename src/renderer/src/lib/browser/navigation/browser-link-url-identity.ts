import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../shared/browser/navigation/browser-url'

/** Credential-bearing requests cannot use their redacted stored URL as an identity. */
export function browserLinkUrlIdentity(url: string): string | null {
  const normalized = /^https?:\/\//i.test(url.trim()) ? normalizeBrowserNavigationUrl(url) : null
  if (!normalized || redactKagiSessionToken(normalized) !== normalized) {
    return null
  }
  const parsed = new URL(normalized)
  return parsed.username || parsed.password ? null : normalized
}
