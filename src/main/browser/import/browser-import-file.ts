import { createHash, randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserDataImportRequest,
  BrowserDataImportResult,
  BrowserImportFileChoice,
  BrowserImportFileKind
} from '#shared/browser/import/browser-data-import-types'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '#shared/file-content/node-bounded-file-reader'
import {
  BROWSER_PASSWORD_CSV_MAX_BYTES,
  parseBrowserPasswordCsv
} from '../../browser-passwords/browser-password-csv-import'
import { toBrowserPasswordOrigin } from '../../browser-passwords/browser-password-origin'
import { browserPasswordVaultFor } from '../../browser-passwords/browser-password-vault-access'
import { importBrowserPasswordCsv } from '../../browser-passwords/import-browser-password-csv'
import { translateMain as t } from '../../i18n/main-i18n'
import {
  isTeamBrowserCookieImportBlocked,
  isTeamBrowserPasswordImportBlocked
} from '../browser-team-policy'
import { retainLocalGoogleCookieClearTarget } from '../cookies/browser-google-cookie-clear-target'
import { importCookieFileContent, parseCookieFile } from '../cookies/imports/import-cookie-file'
import { previewCookieFile } from '../cookies/imports/import-validated-cookies'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { retainImportSelection } from './browser-import-selection'
import { cookieCategoryResult } from './browser-data-import-categories'

type FileGrant = {
  id: string
  profileId: string
  kind: BrowserImportFileKind
  path: string
  digest: string
  cookiesExpireAt?: number
  release: () => void
}

const files = new WeakMap<Electron.WebContents, Map<string, FileGrant>>()

export function fileKindAvailable(kind: BrowserImportFileKind, profileId: string): boolean {
  return kind === 'passwords'
    ? !isTeamBrowserPasswordImportBlocked() &&
        browserPasswordVaultFor(profileId).availability().available
    : !isTeamBrowserCookieImportBlocked()
}

async function readExport(path: string, kind: BrowserImportFileKind) {
  const limit = kind === 'passwords' ? BROWSER_PASSWORD_CSV_MAX_BYTES : 32 * 1024 * 1024
  const { buffer } = await readNodeFileWithinLimit(path, limit, { regularFileOnly: true })
  return {
    text: buffer.toString('utf8'),
    digest: createHash('sha256').update(buffer).digest('hex')
  }
}

function previewFile(
  kind: BrowserImportFileKind,
  text: string
): { count: number; cookiesExpireAt?: number } {
  if (kind === 'passwords') {
    const csv = parseBrowserPasswordCsv(text)
    return {
      count: csv.rows.filter((row) => row.password && toBrowserPasswordOrigin(row.url)).length
    }
  }
  const cookies = parseCookieFile(text)
  return cookies.ok ? previewCookieFile(cookies.validated) : { count: 0 }
}

// Retain neither the export's contents nor a renderer-supplied path between review and import.
export async function selectImportFile(
  owner: Electron.WebContents,
  profileId: string,
  path: string,
  kinds: BrowserImportFileKind[],
  signal: AbortSignal
): Promise<BrowserImportFileChoice> {
  const name = basename(path).replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
  const suffix = extname(name).toLowerCase()
  const kind = suffix === '.csv' ? 'passwords' : suffix === '.json' ? 'cookies' : null
  if (!kind || !kinds.includes(kind)) {
    return { status: 'invalid', name }
  }
  if (!fileKindAvailable(kind, profileId)) {
    return { status: 'unavailable' }
  }
  try {
    const { text, digest } = await readExport(path, kind)
    if (signal.aborted || owner.isDestroyed()) {
      return { status: 'canceled' }
    }
    const { count, cookiesExpireAt } = previewFile(kind, text)
    if (!count) {
      return { status: 'invalid', name }
    }
    const id = randomUUID()
    const grants = files.get(owner) ?? new Map<string, FileGrant>()
    for (const grant of grants.values()) {
      if (grant.kind === kind && grant.profileId === profileId) {
        grant.release()
      }
    }
    const release = retainImportSelection(owner, [id], () => grants.delete(id))
    grants.set(id, { id, profileId, path, kind, digest, cookiesExpireAt, release })
    files.set(owner, grants)
    return { status: 'selected', file: { id, kind, name, count } }
  } catch (error) {
    if (signal.aborted) {
      return { status: 'canceled' }
    }
    return { status: error instanceof NodeFileReadTooLargeError ? 'too-large' : 'unreadable', name }
  }
}

export async function importSelectedFile(
  owner: Electron.WebContents,
  request: BrowserDataImportRequest,
  signal?: AbortSignal
): Promise<BrowserDataImportResult> {
  const { profileId, categories, browserProfile } = request
  const grant = browserProfile ? files.get(owner)?.get(browserProfile) : undefined
  const expired = {
    ok: false as const,
    reasonCode: 'importSourceExpired',
    reason: t('browser.import.files.expired', 'Choose the exported file again to continue.')
  }
  if (
    !grant ||
    grant.profileId !== profileId ||
    !categories[grant.kind] ||
    categories.passwords === categories.cookies ||
    categories.history ||
    categories.extensions ||
    request.sshTargetId ||
    request.sites
  ) {
    return expired
  }
  const source = await readExport(grant.path, grant.kind).catch(() => null)
  if (signal?.aborted) {
    return { ok: false, reason: t('browser.import.canceled', 'Import was canceled.') }
  }
  const profile = browserSessionRegistry.getProfile(profileId)
  if (
    !source ||
    grant.digest !== source.digest ||
    files.get(owner)?.get(grant.id) !== grant ||
    !profile ||
    !fileKindAvailable(grant.kind, profileId)
  ) {
    return expired
  }
  const result = { ok: true as const, browserFamily: 'file', browserLabel: basename(grant.path) }
  if (grant.kind === 'passwords') {
    const imported = importBrowserPasswordCsv(browserPasswordVaultFor(profileId), source.text)
    if (!imported.ok) {
      return {
        ok: false,
        reason: t('browser.import.passwordsFailed', "Passwords couldn't be imported.")
      }
    }
    grant.release()
    return { ...result, categories: { passwords: { status: 'success', ...imported.summary } } }
  }
  const imported = await importCookieFileContent(source.text, profile.partition, { signal }).catch(
    () => browserCookieImportFailure('importFailed', { browser: result.browserLabel })
  )
  // Invalid pairs count as rejected writes even if the last usable cookie expired.
  if (
    imported.ok &&
    imported.summary.importedCookies === 0 &&
    (!imported.summary.writeRejectedCookies || (grant.cookiesExpireAt ?? Infinity) <= Date.now())
  ) {
    grant.release()
    return {
      ...expired,
      reason: t(
        'browser.import.files.cookiesExpired',
        'These cookies have expired. Export a new file and try again.'
      )
    }
  }
  const receipt = imported.ok
    ? retainLocalGoogleCookieClearTarget(imported, profile, profileId)
    : imported
  const cookies = cookieCategoryResult(receipt, result.browserLabel)
  if (cookies.status !== 'error') {
    browserSessionRegistry.updateProfileSource(profileId, {
      browserFamily: 'manual',
      importedAt: Date.now()
    })
    grant.release()
  }
  return { ...result, categories: { cookies } }
}
