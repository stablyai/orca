import type { BrowserPasswordImportResult } from '#shared/browser/passwords/browser-passwords-types'
import type { BrowserPasswordStore } from './browser-password-store'
import { parseBrowserPasswordCsv } from './browser-password-csv-import'
import { toBrowserPasswordOrigin } from './browser-password-origin'

export function importBrowserPasswordCsv(
  vault: BrowserPasswordStore,
  text: string
): BrowserPasswordImportResult {
  const parsed = parseBrowserPasswordCsv(text)
  if (parsed.error) {
    return { ok: false, reason: 'failed', message: parsed.error }
  }
  const rows = parsed.rows.flatMap((row) => {
    const origin = toBrowserPasswordOrigin(row.url)
    return origin
      ? [{ origin, username: row.username, password: row.password, note: row.note }]
      : []
  })
  const imported = vault.importRows(rows)
  if (!imported.ok) {
    return { ok: false, reason: 'failed' }
  }
  const invalid = imported.value.invalid + parsed.invalid + (parsed.rows.length - rows.length)
  return { ok: true, summary: { ...imported.value, invalid } }
}
