import type { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import type {
  BrowserHistorySqliteFormat,
  BrowserHistorySqliteReadResult
} from './browser-history-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'

export function readBrowserHistory(
  client: ForeignSqliteReaderClient,
  dbPath: string,
  format: BrowserHistorySqliteFormat
): Promise<BrowserHistorySqliteReadResult> {
  return client.browserHistoryLane.read(JSON.stringify([format, dbPath]), (id) => ({
    id,
    kind: 'browserHistory',
    dbPath,
    format
  }))
}

/** Null when the worker could not answer, so callers don't remember a failure as "no source". */
export function readBrowserSiteCookieSource(
  client: ForeignSqliteReaderClient,
  site: string,
  nowMs: number
): Promise<SiteCookieSourceRead | null> {
  return client.browserSiteCookieSourceLane
    .readWithStatus(`${site}\u0000${nowMs}`, (id) => ({
      id,
      kind: 'browserSiteCookieSource',
      site,
      nowMs
    }))
    .then((result) => (result.ok ? result.value : null))
}
