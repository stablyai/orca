import { createHash } from 'node:crypto'
import { session } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import { openCookieClearStore } from '../browser-cookie-clear-store'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { cookieImportSite } from '../../../../shared/browser/cookies/cookie-import-sites'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import {
  cookieImportRecordRevision,
  readCookieImportPartitionGeneration,
  readCookieImportRecord,
  recordCookieImport
} from './browser-cookie-import-record'
import {
  preserveMissingFingerprints,
  recordedRefreshSites,
  siteChangedSinceImport,
  siteValuesDiffer,
  type CookieFingerprint,
  type CookieImportSiteRecord
} from './cookie-import-record-model'

function partitionCoordinates(cookie: CdpCookie): CookieFingerprint['k'] {
  if (cookie.partitionKeyOpaque) {
    return undefined
  }
  const key = cookie.partitionKey
  if (!key) {
    return null
  }
  return key.topLevelSite && key.hasCrossSiteAncestor !== undefined
    ? [key.topLevelSite, key.hasCrossSiteAncestor]
    : undefined
}

async function readJarSiteFingerprints(
  partition: string,
  sites: ReadonlySet<string>
): Promise<Map<string, CookieFingerprint[]>> {
  const bySite = new Map<string, CookieFingerprint[]>()
  if (sites.size === 0) {
    return bySite
  }
  const siteByDomain = new Map<string, string | null>()
  const store = openCookieClearStore(session.fromPartition(partition))
  const cookies = await store.readAllCdpCookies().finally(store.dispose)
  for (const cookie of cookies) {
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
      k: partitionCoordinates(cookie),
      h: createHash('sha256').update(cookie.value).digest('base64url').slice(0, 16),
      ...(cookie.session || cookie.expires === undefined ? {} : { e: cookie.expires }),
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
  refresh: NonNullable<CookieImportOptions['refresh']>,
  generation: number
) {
  const { record, changedSites } = refresh
  const includeChanged = changedSites !== undefined || refresh.includeChanged === true
  const recordedSites = recordedRefreshSites(record, changedSites)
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

function importedSites(
  importedDomains: readonly string[],
  targets?: readonly string[]
): Set<string> {
  const requested = targets ? new Set(targets) : null
  const sites = new Set<string>()
  for (const domain of importedDomains) {
    const site = cookieImportSite(domain)
    if (site && (!requested || requested.has(site))) {
      sites.add(site)
    }
  }
  return sites
}

export type PublishCookieRecord = () => Promise<void>

export async function stageBrowserCookieImport(
  browser: DetectedBrowser,
  partition: string,
  options: CookieImportOptions,
  importedDomains: readonly string[],
  expectedGeneration: number
): Promise<PublishCookieRecord | undefined> {
  const sites = importedSites(importedDomains, options.sites)
  if (sites.size === 0) {
    return
  }
  const at = Date.now()
  const expectedRecord = await readCookieImportRecord(partition)
  const fingerprints = await readJarSiteFingerprints(partition, sites)
  return async () => {
    await recordCookieImport(partition, {
      expectedRecord,
      source: sourceRecord(browser),
      full: options.sites === undefined,
      at,
      sites: siteRecords(fingerprints, sites, () => at),
      expectedGeneration,
      isAuthorized: options.shouldWrite
    })
  }
}

/** Plans which recorded sites to refresh and which changed in Orca and should be kept. */
export async function prepareCookieRefresh(
  browser: DetectedBrowser,
  partition: string,
  refresh: NonNullable<CookieImportOptions['refresh']>,
  expectedGeneration?: number
): Promise<CookieRefreshPlan | { result: BrowserCookieImportResult }> {
  const generation = expectedGeneration ?? readCookieImportPartitionGeneration(partition)
  if (readCookieImportPartitionGeneration(partition) !== generation) {
    return { result: browserCookieImportFailure('noRefreshSource') }
  }
  const record = await readCookieImportRecord(partition)
  if (readCookieImportPartitionGeneration(partition) !== generation) {
    return { result: browserCookieImportFailure('noRefreshSource') }
  }
  const source = sourceRecord(browser)
  if (
    record !== refresh.record ||
    record.source.browserFamily !== source.browserFamily ||
    record.source.profileDirectory !== source.profileDirectory
  ) {
    return { result: browserCookieImportFailure('noRefreshSource') }
  }
  return buildPlan(browser, partition, refresh, generation)
}

/** Import records are replaced, never mutated, so identity pins the exact approved sites and source. */
export async function canApplyCookieRefresh(
  partition: string,
  plan: CookieRefreshPlan
): Promise<boolean> {
  if (!plan.includeChanged) {
    const current = await readJarSiteFingerprints(partition, new Set(plan.targets))
    const now = Date.now() / 1_000
    if (
      plan.targets.some((site) =>
        siteChangedSinceImport(plan.record.sites[site]!.cookies, current.get(site) ?? [], now)
      )
    ) {
      return false
    }
  }
  return (await readCookieImportRecord(partition)) === plan.record
}

/** Finalizes a refresh: classifies refreshed vs up-to-date sites and updates the import record. */
export async function finishCookieRefresh(
  partition: string,
  plan: CookieRefreshPlan,
  imported: BrowserCookieImportResult | null,
  isAuthorized: () => boolean,
  stage: (publish: PublishCookieRecord) => void
): Promise<BrowserCookieImportResult> {
  // A source that signed out or expired leaves Orca's jar alone rather than failing Refresh.
  if (
    imported &&
    !imported.ok &&
    (!imported.reasonCode || !EMPTY_SOURCE_CODES.has(imported.reasonCode))
  ) {
    return imported
  }
  const summary = imported?.ok
    ? imported.summary
    : { totalCookies: 0, importedCookies: 0, skippedCookies: 0, domains: [] }
  // An import can change other targets between planning and acquiring the jar lock.
  const written =
    summary.importedCookies > 0 ? importedSites(summary.domains, plan.targets) : new Set<string>()
  const after = await readJarSiteFingerprints(partition, written)
  const writtenTargets = plan.targets.filter((s) => written.has(s))
  const refreshedSites = writtenTargets.filter((s) =>
    siteValuesDiffer(plan.before.get(s) ?? [], after.get(s) ?? [])
  )
  const refreshed = new Set(refreshedSites)
  const incomplete =
    (summary.writeRejectedCookies ?? 0) > 0 ||
    summary.warning?.code === 'cookies-undecryptable' ||
    (summary.partitionSkippedCookies ?? 0) > 0
  const changed = new Set(plan.changed)
  // A partial write may have renewed a preference but failed to restore a signed-out session.
  const sitesToUpdate = writtenTargets.filter((s) =>
    changed.has(s)
      ? !incomplete
      : siteValuesDiffer(plan.before.get(s) ?? [], after.get(s) ?? [], true)
  )
  const nowSeconds = Date.now() / 1_000
  for (const site of sitesToUpdate) {
    if (!changed.has(site)) {
      after.set(
        site,
        preserveMissingFingerprints(
          plan.record.sites[site]!.cookies,
          after.get(site) ?? [],
          nowSeconds
        )
      )
    }
  }
  const refresh: NonNullable<BrowserCookieImportSummary['refresh']> = {
    refreshedSites,
    // Failures are counted across the batch, so no unchanged site is provably current.
    upToDateSites: incomplete ? [] : plan.targets.filter((s) => !refreshed.has(s)),
    keptChangedSites: plan.keptChangedSites
  }
  stage(async () => {
    const published = await recordCookieImport(partition, {
      source: plan.source,
      full: false,
      at: plan.now,
      refreshed: !incomplete || refreshed.size > 0,
      sites: siteRecords(after, sitesToUpdate, (site) =>
        refreshed.has(site) ? plan.now : (plan.record.sites[site]?.importedAt ?? plan.now)
      ),
      expectedGeneration: plan.generation,
      isAuthorized,
      expectedRecord: plan.record
    })
    if (published) {
      refresh.recordRevision = cookieImportRecordRevision(published)
    }
  })
  return { ok: true, profileId: '', summary: { ...summary, refresh } }
}
