import { redactKagiSessionToken } from '../../../shared/browser/navigation/browser-url'
import { BrowserError } from '../browser-error'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export function browserNavigationError(error: unknown, ...urls: string[]): Error {
  const failedUrl = isPlainRecord(error) && typeof error.url === 'string' ? error.url : ''
  return [...urls, failedUrl].some((url) => redactKagiSessionToken(url) !== url)
    ? new BrowserError('browser_navigation_failed', 'Private navigation failed.')
    : error instanceof Error
      ? error
      : new Error('The browser page could not load')
}
