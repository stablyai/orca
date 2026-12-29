import { countCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import { summarizePartitionSkips } from '../browser-cookie-partition-summary'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '#shared/browser/workspaces/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from '../policy/cookie-import-exclusions'
import { normalizeCookieImportDomain } from '../policy/cookie-domain'
import { cookieImportSiteFilter } from '../policy/cookie-import-site-filter'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { acquireCookieMutationLock } from '../mutation/cookie-mutation-lock'
import { isTeamBrowserCookieImportBlocked } from '../../browser-team-policy'
import {
  emptyImportWritePhase,
  isExpiredImportRow,
  planImportWrites,
  writeImportedCookies,
  type ImportWritePhase
} from '../browser-cookie-import-write'
import type { ProtectedCookieSlot } from '../browser-cookie-coordinate'
import { diag } from '../browser-cookie-import-diagnostics'
import {
  chromiumRejectsCookiePair,
  type ValidatedCookie
} from '../sources/browser-cookie-validation'
import type { CookieImportTarget, CookieImportOptions } from './cookie-import-contracts'

function planValidatedCookies(cookies: ValidatedCookie[]) {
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
  const invalidDomainSkipped = cookies.length - validDomainCookies.length
  return {
    plan: planImportWrites(importableCookies),
    invalidDomainSkipped,
    integritySkipped,
    nonTransplantableSkipped
  }
}

export function previewCookieFile(cookies: ValidatedCookie[]) {
  const { plan } = planValidatedCookies(cookies)
  const domains: string[] = []
  let lastExpiry = 0
  for (const cookie of plan.writes) {
    if (!isExpiredImportRow(cookie) && !chromiumRejectsCookiePair(cookie.name, cookie.value)) {
      domains.push(cookie.domain)
      lastExpiry = Math.max(lastExpiry, cookie.expirationDate ?? Infinity)
    }
  }
  return { count: countCookieImportSites(domains), cookiesExpireAt: lastExpiry * 1000 }
}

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
  const { plan, invalidDomainSkipped, integritySkipped, nonTransplantableSkipped } =
    planValidatedCookies(cookies)
  const googleCookiesSkipped = nonTransplantableSkipped
  diag(
    `importValidatedCookies: ${cookies.length} validated, ${invalidDomainSkipped} unsafe-domain skipped, ${integritySkipped} source-bound skipped, ${nonTransplantableSkipped} non-transplantable skipped of ${totalInput} total, partition="${targetPartition}"`
  )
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
  let skipped = totalInput - plan.writes.length
  // Rewriting a value would import a different cookie; refuse what Chromium itself refuses.
  const writable: ValidatedCookie[] = []
  const protectedSlots: ProtectedCookieSlot[] = [...(options.protectedSlots ?? [])]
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
  let phase: ImportWritePhase = emptyImportWritePhase()
  const cookieClearStore = writable.length > 0 ? target.openWriteStore() : null

  if (cookieClearStore) {
    const releaseMutationLock = await acquireCookieMutationLock(target.mutationLockOwner)
    try {
      if (isTeamBrowserCookieImportBlocked()) {
        return browserCookieImportFailure('blockedByTeamPolicy')
      }
      if (options.signal?.aborted) {
        return { ok: false, reason: 'Import was canceled.' }
      }
      if (options.shouldWrite && !options.shouldWrite()) {
        return browserCookieImportFailure('noRefreshSource')
      }
      phase = await writeImportedCookies(cookieClearStore, writable, {
        log: diag,
        protectedSlots
      })
      skipped += phase.writeRejected + phase.expired + phase.slotCollisions
    } finally {
      try {
        cookieClearStore.dispose()
      } finally {
        releaseMutationLock()
      }
    }
  }

  if (phase.importedCount > 0) {
    try {
      await target.flushStore?.()
    } catch (error) {
      diag(`  cookie flush failed: ${String(error)}`)
    }
  }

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

  return { ok: true, profileId: '', summary }
}
