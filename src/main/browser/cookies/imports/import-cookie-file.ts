import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { readFile } from 'node:fs/promises'
import {
  chromiumRejectsCookiePair,
  validateCookieEntry,
  type RawCookieEntry,
  type ValidatedCookie
} from '../sources/browser-cookie-validation'
import { importCookiesIntoPartition } from './import-cookies-into-partition'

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
  return importCookiesIntoPartition(parsed.validated, parsed.total, targetPartition, options)
}
