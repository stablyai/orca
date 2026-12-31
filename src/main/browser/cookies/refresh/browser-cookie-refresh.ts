import { createHash } from 'node:crypto'
import { session } from 'electron'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { cookieImportSite } from '#shared/browser/cookies/cookie-import-sites'
import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import {
  readCookieImportPartitionGeneration,
  readCookieImportRecord,
  recordCookieImport
} from './browser-cookie-import-record'
import {
  siteChangedSinceImport,
  siteValuesDiffer,
  type CookieFingerprint,
  type CookieImportRecord,
  type CookieImportSiteRecord
} from './cookie-import-record-model'

async function readJarSiteFingerprints(
  partition: string,
  sites: ReadonlySet<string>
): Promise<Map<string, CookieFingerprint[]>> {
  const bySite = new Map<string, CookieFingerprint[]>()
  if (sites.size === 0) {
    return bySite
  }
  const siteByDomain = new Map<string, string | null>()
  for (const cookie of await session.fromPartition(partition).cookies.get({})) {
    const domain = cookie.domain ?? ''
    let site = siteByDomain.get(domain)
    if (site === undefined) {
      site = cookieImportSite(domain)
      siteByDomain.set(domain, site)
    }
    if (!site || !sites.has(site)) {
      continue
    }
    const list = bySite.get(site) ?? []
    list.push({
      n: cookie.name,
      d: domain,
      p: cookie.path ?? '/',
      h: createHash('sha256').update(cookie.value).digest('base64url').slice(0, 16),
      ...(cookie.expirationDate === undefined ? {} : { e: cookie.expirationDate }),
      ...(cookie.httpOnly ? { ho: 1 as const } : {})
    })
    bySite.set(site, list)
  }
  return bySite
}

const EMPTY_SOURCE_CODES = new Set([
  'noCookies',
  'noCookiesForSites',
  'noValidCookies',
  'allCookiesExpired'
])

export type CookieRefreshPlan = Awaited<ReturnType<typeof buildPlan>>

async function buildPlan(
  browser: DetectedBrowser,
  partition: string,
  includeChanged: boolean,
  record: CookieImportRecord,
  generation: number,
  recordedSites: string[]
) {
  const before = await readJarSiteFingerprints(partition, new Set(recordedSites))
  const now = Date.now()
  const changed = recordedSites.filter((s) =>
    siteChangedSinceImport(record.sites[s]?.cookies ?? [], before.get(s) ?? [], now / 1_000)
  )
  const changedSet = new Set(changed)
  return {
    generation,
    record,
    source: sourceRecord(browser),
    includeChanged,
    now,
    before,
    changed,
    targets: includeChanged ? recordedSites : recordedSites.filter((s) => !changedSet.has(s)),
    keptChangedSites: includeChanged ? [] : changed
  }
}

const sourceRecord = (b: DetectedBrowser) => ({
  browserFamily: b.family,
  profileDirectory: b.selectedProfile,
  profileName: b.profiles.find((e) => e.directory === b.selectedProfile)?.name ?? b.selectedProfile
})

const siteRecords = (
  fps: Map<string, CookieImportSiteRecord['cookies']>,
  sites: Iterable<string>,
  importedAt: (site: string) => number
): Record<string, CookieImportSiteRecord> =>
  Object.fromEntries(
    [...sites].map((s) => [s, { importedAt: importedAt(s), cookies: fps.get(s) ?? [] }])
  )

export async function recordBrowserCookieImport(
  browser: DetectedBrowser,
  partition: string,
  options: CookieImportOptions,
  importedDomains: readonly string[],
  expectedGeneration?: number
): Promise<void> {
  const requested = options.sites ? new Set(options.sites) : null
  const sites = new Set<string>()
  for (const domain of importedDomains) {
    const site = cookieImportSite(domain)
    if (site && (!requested || requested.has(site))) {
      sites.add(site)
    }
  }
  if (sites.size === 0) {
    return
  }
  const at = Date.now()
  await recordCookieImport(partition, {
    source: sourceRecord(browser),
    full: options.sites === undefined,
    at,
    sites: siteRecords(await readJarSiteFingerprints(partition, sites), sites, () => at),
    expectedGeneration
  })
}

/** Plans which recorded sites to refresh and which changed in Orca and should be kept. */
export async function prepareCookieRefresh(
  browser: DetectedBrowser,
  partition: string,
  { includeChanged, approval }: NonNullable<CookieImportOptions['refresh']>
): Promise<CookieRefreshPlan | { result: BrowserCookieImportResult }> {
  const generation = readCookieImportPartitionGeneration(partition)
  const record = await readCookieImportRecord(partition)
  const source = sourceRecord(browser)
  if (
    !record ||
    record.source.browserFamily !== source.browserFamily ||
    record.source.profileDirectory !== source.profileDirectory
  ) {
    return { result: browserCookieImportFailure('noRefreshSource') }
  }
  const sites = Object.keys(record.sites)
  if (
    approval &&
    (approval.partition !== partition ||
      approval.generation !== generation ||
      approval.browserFamily !== source.browserFamily ||
      approval.profileDirectory !== source.profileDirectory ||
      sites.length === 0 ||
      sites.length !== approval.sites.length ||
      approval.sites.some((site) => !Object.hasOwn(record.sites, site)))
  ) {
    return { result: browserCookieImportFailure('notAuthorized') }
  }
  return buildPlan(browser, partition, includeChanged, record, generation, sites)
}

/** Finalizes a refresh: classifies refreshed vs up-to-date sites and updates the import record. */
export async function finishCookieRefresh(
  partition: string,
  plan: CookieRefreshPlan,
  imported: BrowserCookieImportResult | null
): Promise<BrowserCookieImportResult> {
  // A source that signed out or expired leaves Orca's jar alone rather than failing Refresh.
  if (
    imported &&
    !imported.ok &&
    (!imported.reasonCode || !EMPTY_SOURCE_CODES.has(imported.reasonCode))
  ) {
    return imported
  }
  const after = await readJarSiteFingerprints(partition, new Set(plan.targets))
  const refreshedSites = plan.targets.filter((s) =>
    siteValuesDiffer(plan.before.get(s) ?? [], after.get(s) ?? [])
  )
  const renewed = imported?.ok
    ? plan.targets.filter((s) =>
        siteValuesDiffer(plan.before.get(s) ?? [], after.get(s) ?? [], true)
      )
    : []
  const refreshed = new Set(refreshedSites)
  const summary = imported?.ok
    ? imported.summary
    : { totalCookies: 0, importedCookies: 0, skippedCookies: 0, domains: [] }
  const writtenSites = new Set(summary.domains.map(cookieImportSite))
  const sitesToUpdate = [
    ...new Set([...refreshedSites, ...renewed, ...(plan.includeChanged ? plan.changed : [])])
  ].filter((site) => writtenSites.has(site))
  await recordCookieImport(partition, {
    source: plan.source,
    full: false,
    at: plan.now,
    refreshed: true,
    sites: siteRecords(after, sitesToUpdate, (site) =>
      refreshed.has(site) ? plan.now : (plan.record.sites[site]?.importedAt ?? plan.now)
    ),
    expectedGeneration: plan.generation,
    requireMatchingSource: true
  })
  return {
    ok: true,
    profileId: '',
    summary: {
      ...summary,
      refresh: {
        refreshedSites,
        upToDateSites: plan.targets.filter((s) => !refreshed.has(s)),
        keptChangedSites: plan.keptChangedSites
      }
    }
  }
}
