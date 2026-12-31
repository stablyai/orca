import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { readFile } from 'node:fs/promises'
import {
  chromiumRejectsCookiePair,
  validateCookieEntry,
  type RawCookieEntry,
  type ValidatedCookie
} from '../sources/browser-cookie-validation'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import { importValidatedCookies } from './import-validated-cookies'
import { saveSessionCookiesAfterImport } from '../session-restore/browser-session-cookie-save-now'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'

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
  options: { saveSessionCookies?: boolean } = {}
): Promise<BrowserCookieImportResult> {
  let rawContent: string
  try {
    rawContent = await readFile(filePath, 'utf-8')
  } catch {
    return browserCookieImportFailure('fileUnreadable')
  }

  return importCookieFileContent(rawContent, targetPartition, options)
}

export function parseCookieFile(
  rawContent: string
):
  | { ok: true; validated: ValidatedCookie[]; total: number }
  | Extract<BrowserCookieImportResult, { ok: false }> {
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

  return { ok: true, validated, total: entries.length }
}

export async function importCookieFileContent(
  rawContent: string,
  targetPartition: string,
  options: { saveSessionCookies?: boolean; signal?: AbortSignal } = {}
): Promise<BrowserCookieImportResult> {
  const parsed = parseCookieFile(rawContent)
  if (!parsed.ok) {
    return parsed
  }
  const hasProfileLookup = typeof browserSessionRegistry.profileIdForPartition === 'function'
  const targetProfileId = browserSessionRegistry.profileIdForPartition?.(targetPartition) ?? null
  if (hasProfileLookup && targetProfileId === null && !isBrowserRoutePartition(targetPartition)) {
    return browserCookieImportFailure('profileNotFound')
  }
  try {
    await browserSessionRegistry.ensureSessionInitialized?.(targetPartition, {
      waitForCookieRestore: true
    })
  } catch (error) {
    if (
      targetProfileId !== null &&
      browserSessionRegistry.profileIdForPartition?.(targetPartition) !== targetProfileId
    ) {
      return browserCookieImportFailure('profileNotFound')
    }
    throw error
  }
  if (
    targetProfileId !== null &&
    browserSessionRegistry.profileIdForPartition?.(targetPartition) !== targetProfileId
  ) {
    return browserCookieImportFailure('profileNotFound')
  }
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const result = await importValidatedCookies(
    parsed.validated,
    parsed.total,
    cookieImportTarget(targetPartition),
    {
      signal: options.signal,
      shouldWrite: () =>
        targetProfileId === null ||
        browserSessionRegistry.profileIdForPartition?.(targetPartition) === targetProfileId
    }
  )
  if (result.ok && result.summary.importedCookies > 0 && options.saveSessionCookies !== false) {
    await saveSessionCookiesAfterImport(targetPartition)
  }
  return result
}
