import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { readFile } from 'node:fs/promises'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  deleteCookieImportRecord,
  readCookieImportPartitionGeneration
} from '../refresh/browser-cookie-import-record'
import {
  chromiumRejectsCookiePair,
  validateCookieEntry,
  type RawCookieEntry,
  type ValidatedCookie
} from '../sources/browser-cookie-validation'
import type { CookieImportChanges } from '../refresh/cookie-import-fingerprints'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import { admitBrowserCookieImportTarget } from './browser-cookie-import-admission'
import { runCookieImportTransaction } from './cookie-import-transaction'
import { importValidatedCookies } from './import-validated-cookies'
import { saveSessionCookiesAfterImport } from '../session-restore/browser-session-cookie-save-now'

// Playwright's storageState wraps the list as {cookies: [...]}.
function cookieFileEntries(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed
  }
  if (typeof parsed === 'object' && parsed !== null && 'cookies' in parsed) {
    return Array.isArray(parsed.cookies) ? parsed.cookies : null
  }
  return null
}

export async function importCookiesFromFile(
  filePath: string,
  targetPartition: string,
  options: {
    expectedGeneration?: number
    shouldWrite?: () => boolean
    signal?: AbortSignal
  } = {}
): Promise<BrowserCookieImportResult> {
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  // Capture target identity and clear generation before any async file read so a clear during readFile wins.
  const targetProfileId = browserSessionRegistry.profileIdForPartition(targetPartition)
  if (targetProfileId === null && !isBrowserRoutePartition(targetPartition)) {
    return browserCookieImportFailure('profileNotFound')
  }
  const expectedGeneration =
    options.expectedGeneration ?? readCookieImportPartitionGeneration(targetPartition)

  let rawContent: string
  try {
    rawContent = await readFile(filePath, 'utf-8')
  } catch {
    return browserCookieImportFailure('fileUnreadable')
  }

  let parsed: unknown
  try {
    parsed = parseJsonWithoutByteOrderMark(rawContent)
  } catch {
    return browserCookieImportFailure('fileInvalidJson')
  }

  const entries = cookieFileEntries(parsed)
  if (!entries) {
    return browserCookieImportFailure('fileNotArray')
  }

  if (entries.length === 0) {
    return browserCookieImportFailure('fileEmpty')
  }

  const validated: ValidatedCookie[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const cookie = validateCookieEntry(entry as RawCookieEntry)
    if (cookie) {
      validated.push(cookie)
    }
  }

  // A file whose every pair Chromium refuses imported nothing; report it as invalid, not as an empty success.
  if (validated.every((cookie) => chromiumRejectsCookiePair(cookie.name, cookie.value))) {
    return browserCookieImportFailure('fileNoValidCookies', { count: entries.length })
  }

  const admission = await admitBrowserCookieImportTarget(targetPartition, {
    expectedGeneration,
    signal: options.signal,
    shouldWrite: options.shouldWrite
  })
  if (!admission.ok) {
    return admission.result
  }
  return runCookieImportTransaction(
    targetPartition,
    admission,
    { browserFamily: 'manual' },
    async () => {
      const changes: CookieImportChanges = { written: [], removed: new Set() }
      let result: BrowserCookieImportResult | undefined
      let revokeFailed = false
      try {
        result = await importValidatedCookies(
          validated,
          entries.length,
          cookieImportTarget(targetPartition),
          {
            changes,
            signal: options.signal,
            shouldWrite: () => admission.revalidate() === null
          }
        )
      } catch (error) {
        if (!changes.submitted) {
          throw error
        }
        result = { ok: false, reason: 'Orca could not verify which cookies were imported.' }
      } finally {
        // A submitted batch may have landed even if readback or cancellation prevented confirmation.
        if (changes.written.length > 0 || (changes.submitted && !result?.ok)) {
          try {
            await deleteCookieImportRecord(targetPartition)
          } catch {
            revokeFailed = true
          }
        }
      }
      const postWriteInvalid = admission.revalidate()
      if (postWriteInvalid) {
        return postWriteInvalid
      }
      if (result.ok && result.summary.importedCookies > 0) {
        const saveFailure = await saveSessionCookiesAfterImport(targetPartition)
        const afterSaveInvalid = admission.revalidate() ?? saveFailure
        if (afterSaveInvalid) {
          return afterSaveInvalid
        }
        if (revokeFailed) {
          return {
            ok: false,
            reason: 'Cookies were imported, but Orca could not clear the previous refresh source.'
          }
        }
      }
      return result
    }
  )
}
