import { summarizePartitionSkips } from '../browser-cookie-partition-summary'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from '../policy/cookie-import-exclusions'
import { normalizeCookieImportDomain } from '../policy/cookie-domain'
import { cookieImportSiteFilter } from '../policy/cookie-import-site-filter'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { isCookieSessionRetired, withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import {
  emptyImportWritePhase,
  isExpiredImportRow,
  planImportWrites,
  writeImportedCookies
} from '../browser-cookie-import-write'
import type { ProtectedCookieSlot } from '../browser-cookie-coordinate'
import { diag } from '../browser-cookie-import-diagnostics'
import {
  chromiumRejectsCookiePair,
  type ValidatedCookie
} from '../sources/browser-cookie-validation'
import type { CookieImportTarget, CookieImportOptions } from './cookie-import-contracts'

export async function importValidatedCookies(
  sourceCookies: ValidatedCookie[],
  sourceTotal: number,
  target: CookieImportTarget,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  const targetPartition = target.partition
  const inSites = cookieImportSiteFilter(options.sites)
  const cookies = inSites ? sourceCookies.filter((cookie) => inSites(cookie.domain)) : sourceCookies
  // Out-of-scope cookies are neither imported nor skipped.
  const totalInput = sourceTotal - (sourceCookies.length - cookies.length)
  if (options.sites && cookies.length === 0) {
    return browserCookieImportFailure('noCookiesForSites', { sites: options.sites.join(', ') })
  }
  const importDomainCache = new Map<string, boolean>()
  const validDomainCookies = cookies.filter((cookie) => {
    let valid = importDomainCache.get(cookie.domain)
    if (valid === undefined) {
      valid = normalizeCookieImportDomain(cookie.domain) !== null
      importDomainCache.set(cookie.domain, valid)
    }
    return valid
  })
  const sourceBoundFiltered = validDomainCookies.filter(
    (cookie) => !isGoogleSourceBoundCookie(cookie.name, cookie.domain)
  )
  // Preserve device-bound sessions.
  const importableCookies = sourceBoundFiltered.filter(
    (cookie) => !isNonTransplantableCookieDomain(cookie.domain)
  )
  const integritySkipped = validDomainCookies.length - sourceBoundFiltered.length
  const nonTransplantableSkipped = sourceBoundFiltered.length - importableCookies.length
  const googleCookiesSkipped = nonTransplantableSkipped
  const invalidDomainSkipped = cookies.length - validDomainCookies.length
  diag(
    `importValidatedCookies: ${cookies.length} validated, ${invalidDomainSkipped} unsafe-domain skipped, ${integritySkipped} source-bound skipped, ${nonTransplantableSkipped} non-transplantable skipped of ${totalInput} total, partition="${targetPartition}"`
  )
  // Refuse unsupported reporting before opening the jar.
  const plan = planImportWrites(importableCookies)

  // Refuse before mutation when an older client cannot report partition skips.
  if (options.canReportPartitionSkippedCookies === false && plan.skips.length > 0) {
    return {
      ok: false,
      reason:
        'This Orca client cannot report cookies skipped for an unreadable site partition. Update Orca on this device and try again.'
    }
  }
  // Partition skips are already part of skippedCookies; count them only once.
  const partitionSkipped = plan.skips.length
  let skipped = totalInput - importableCookies.length + partitionSkipped
  // Rewriting a value would import a different cookie; refuse what Chromium itself refuses.
  const writable: ValidatedCookie[] = []
  const protectedSlots: ProtectedCookieSlot[] = []
  for (const cookie of plan.writes) {
    if (chromiumRejectsCookiePair(cookie.name, cookie.value)) {
      if (!isExpiredImportRow(cookie)) {
        protectedSlots.push({
          name: cookie.name,
          domain: cookie.domain,
          path: cookie.path,
          partition: cookie.partition
        })
      }
      continue
    }
    writable.push(cookie)
  }
  const invalidPairRejected = plan.writes.length - writable.length
  skipped += invalidPairRejected
  const canWrite = (): boolean =>
    !options.signal?.aborted &&
    !isCookieSessionRetired(target.mutationLockOwner) &&
    (!options.shouldWrite || options.shouldWrite())
  const result = await withCookieMutationLock(
    target.mutationLockOwner,
    async (): Promise<BrowserCookieImportResult> => {
      if (canWrite() && options.canRefresh && !(await options.canRefresh())) {
        return browserCookieImportFailure('noRefreshSource')
      }
      if (!canWrite()) {
        return options.signal?.aborted
          ? { ok: false, reason: 'Import was canceled.' }
          : browserCookieImportFailure('noRefreshSource')
      }
      // A batch can mutate the jar even when cancellation prevents verification.
      await target.clearPendingImport?.()
      let phase = emptyImportWritePhase()
      if (writable.length > 0) {
        const store = target.openWriteStore({ signal: options.signal, canWrite })
        try {
          phase = await writeImportedCookies(store, writable, {
            log: diag,
            protectedSlots,
            shouldContinue: canWrite
          })
        } finally {
          store.dispose()
        }
      }
      if (phase.aborted || !canWrite()) {
        return options.signal?.aborted
          ? { ok: false, reason: 'Import was canceled.' }
          : browserCookieImportFailure('noRefreshSource')
      }
      skipped += phase.writeRejected + phase.expired + phase.slotCollisions

      diag(
        `importValidatedCookies result: imported=${phase.importedCount} skipped=${skipped} partition-unreadable=${partitionSkipped} invalid-name-or-value=${invalidPairRejected} domains=${phase.domains.size}`
      )

      const writeRejected = phase.writeRejected + invalidPairRejected
      const summary: BrowserCookieImportSummary = {
        totalCookies: totalInput,
        importedCookies: phase.importedCount,
        skippedCookies: skipped,
        ...(writeRejected > 0 ? { writeRejectedCookies: writeRejected } : {}),
        ...(googleCookiesSkipped > 0 ? { googleCookiesSkipped } : {}),
        ...summarizePartitionSkips(plan.skips),
        domains: [...phase.domains].sort()
      }

      const imported = { ok: true as const, profileId: '', summary }
      return phase.importedCount > 0 && options.finishWrite
        ? options.finishWrite(imported)
        : imported
    }
  )
  if (result.ok && result.summary.importedCookies > 0) {
    try {
      await target.flushStore?.()
    } catch (error) {
      diag(`  cookie flush failed: ${String(error)}`)
    }
  }
  return result
}
