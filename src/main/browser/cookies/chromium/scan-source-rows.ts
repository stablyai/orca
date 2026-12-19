import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from '../policy/cookie-import-exclusions'
import { normalizeCookieImportDomain } from '../policy/cookie-domain'
import { isExpiredImportRow } from '../browser-cookie-import-write'
import { chromiumTimestampToUnix } from '../sources/chromium-cookie-time'
import { databaseSameSite } from '../sources/browser-cookie-validation'
import {
  buildUndecryptableWarning,
  cookieEncryptionVersion,
  decodeCookieValueBytes,
  decryptChromiumCookieValue
} from '../sources/browser-cookie-decryption'
import { diag } from '../browser-cookie-import-diagnostics'
import type { ChromiumImportContext } from './import-context'
import type { CookiePriority } from '../storage/cookie-store-contracts'

// Chromium stores net::CookiePriority as 0 (low), 1 (medium) or 2 (high).
const CHROMIUM_COOKIE_PRIORITIES: readonly CookiePriority[] = ['Low', 'Medium', 'High']

export type ChromiumRowScanContext = Omit<
  ChromiumImportContext,
  | 'browser'
  | 'targetSession'
  | 'sourceSnapshot'
  | 'nativePlan'
  | 'memoryLoaded'
  | 'memoryFailed'
  | 'domainSet'
> & { browser: { label: string } }

/** Decrypt readable source rows for the live merge. */
export function scanChromiumCookieRows(
  context: ChromiumRowScanContext
): BrowserCookieImportResult | null {
  const { sourceRows, sourceKey, plannedSourceRows, partitionBySourceRow } = context

  let v11KeyringFailed = 0
  let v12KeyringFailed = 0

  for (const sourceRow of sourceRows) {
    const domain = sourceRow.host_key as string
    const name = sourceRow.name as string

    if (isGoogleSourceBoundCookie(name, domain)) {
      context.integritySkipped++
      continue
    }
    if (isNonTransplantableCookieDomain(domain)) {
      context.nonTransplantableSkipped++
      continue
    }

    const encRaw = sourceRow.encrypted_value
    // node:sqlite returns BLOBs as Uint8Array, rather than Buffer.
    const encBuf = encRaw instanceof Uint8Array ? Buffer.from(encRaw) : null
    const plainRaw = sourceRow.value
    let value: string
    if (encBuf && encBuf.length > 0) {
      const version = cookieEncryptionVersion(encBuf)
      const appBoundIneligible = version === 'v20'
      const decrypted =
        sourceKey && !appBoundIneligible
          ? decryptChromiumCookieValue(encBuf, sourceKey, domain, context.sourceSchemaVersion)
          : null
      if (decrypted === null) {
        // Attribute failures while the encryption version is still available.
        context.decryptFailed++
        if (appBoundIneligible) {
          context.appBoundFailed++
        } else if (sourceKey?.mode === 'aes-128-cbc') {
          if (version === 'v11' && sourceKey.keyringUnavailable === true) {
            context.keyringUnavailableFailed++
            v11KeyringFailed++
          } else if (
            version === 'v12' &&
            !sourceKey.portalKeys?.length &&
            sourceKey.portalKeyFailure !== undefined
          ) {
            context.keyringUnavailableFailed++
            v12KeyringFailed++
          }
        }
        // Keep an existing live cookie at this slot if the source row is live and readable-partitioned.
        if (plannedSourceRows.has(sourceRow)) {
          const expiresUtc = chromiumTimestampToUnix(sourceRow.expires_utc as bigint)
          if (!isExpiredImportRow({ expirationDate: expiresUtc > 0 ? expiresUtc : undefined })) {
            const path =
              typeof sourceRow.path === 'string' && sourceRow.path.length > 0 ? sourceRow.path : '/'
            context.protectedSlots.push({
              name,
              domain,
              path,
              partition: partitionBySourceRow.get(sourceRow)!
            })
          }
        }
        context.skipped++
        continue
      }
      value = decrypted
    } else if (plainRaw instanceof Uint8Array) {
      value = decodeCookieValueBytes(Buffer.from(plainRaw))
    } else if (typeof plainRaw === 'string') {
      value = plainRaw
    } else {
      value = ''
    }

    let validDomain = context.sourceDomainValidity.get(domain)
    if (validDomain === undefined) {
      validDomain = normalizeCookieImportDomain(domain) !== null
      context.sourceDomainValidity.set(domain, validDomain)
    }
    if (!validDomain) {
      context.skipped++
      continue
    }
    // Unreadable partition identities cannot be imported faithfully.
    if (!plannedSourceRows.has(sourceRow)) {
      context.skipped++
      continue
    }

    const path = sourceRow.path as string
    const secure = sourceRow.is_secure === 1n
    const httpOnly = sourceRow.is_httponly === 1n
    // Missing SameSite values use Chromium’s unspecified fallback.
    const sameSite = databaseSameSite(Number(sourceRow.samesite ?? -1))
    const expiresUtc = chromiumTimestampToUnix(sourceRow.expires_utc as bigint)
    if (isExpiredImportRow({ expirationDate: expiresUtc > 0 ? expiresUtc : undefined })) {
      context.skipped++
      continue
    }
    const partition = partitionBySourceRow.get(sourceRow)!
    const priority = CHROMIUM_COOKIE_PRIORITIES[Number(sourceRow.priority ?? 1)]
    context.decryptedCookies.push({
      value,
      domain,
      name,
      path,
      secure,
      httpOnly,
      sameSite,
      expirationDate: expiresUtc > 0 ? expiresUtc : undefined,
      ...(priority ? { priority } : {}),
      partition
    })
  }

  diag(
    `  skipped ${context.integritySkipped} Google integrity cookies (SIDCC/STRP/AEC) and ${context.nonTransplantableSkipped} non-transplantable-domain cookies`
  )
  context.googleCookiesSkipped = context.nonTransplantableSkipped
  const keyringCause =
    sourceKey?.mode === 'aes-128-cbc'
      ? v12KeyringFailed > v11KeyringFailed
        ? sourceKey.portalKeyFailure
        : v11KeyringFailed > v12KeyringFailed
          ? sourceKey.keyringFailure
          : sourceKey.keyringFailure === 'keyring-locked' ||
              sourceKey.portalKeyFailure === 'keyring-locked'
            ? 'keyring-locked'
            : (sourceKey.keyringFailure ?? sourceKey.portalKeyFailure)
      : undefined
  context.undecryptableWarning = buildUndecryptableWarning({
    decryptFailed: context.decryptFailed,
    appBoundFailed: context.appBoundFailed,
    keyringUnavailableFailed: context.keyringUnavailableFailed,
    keyringFailure: keyringCause
      ? { cause: keyringCause, browser: context.browser.label }
      : undefined
  })

  // Refuse before live mutation if an older client cannot report partition skips.
  if (context.partitionSkipped > 0 && context.options.canReportPartitionSkippedCookies === false) {
    return {
      ok: false,
      reason:
        'This Quibo client cannot report cookies skipped for an unreadable site partition. Update Quibo on this device and try again.'
    }
  }
  return null
}
