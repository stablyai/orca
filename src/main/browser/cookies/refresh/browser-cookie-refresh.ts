import { session } from 'electron'
import { openCookieClearStore } from '../browser-cookie-clear-store'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { CdpCookie } from '../browser-cdp-cookie'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import {
  cookieImportRecordRevision,
  deleteCookieImportRecord,
  readCookieImportPartitionGeneration,
  readCookieImportRecord,
  recordCookieImport
} from './browser-cookie-import-record'
import {
  applyConfirmedCookieChanges,
  recordedRefreshSites,
  siteChangedSinceImport,
  siteValuesDiffer,
  type CookieFingerprint,
  type CookieImportSiteRecord
} from './cookie-import-record-model'
import { fingerprintsBySite, type CookieImportChanges } from './cookie-import-fingerprints'

async function readJarSiteFingerprints(
  partition: string,
  sites: ReadonlySet<string>
): Promise<Map<string, CookieFingerprint[]>> {
  if (sites.size === 0) {
    return new Map()
  }
  const store = openCookieClearStore(session.fromPartition(partition))
  const cookies = await store.readAllCdpCookies().finally(store.dispose)
  return fingerprintsBySite(cookies, sites)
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
    now,
    before,
    changed,
    targets: includeChanged ? recordedSites : recordedSites.filter((s) => !changedSet.has(s)),
    keptChangedSites: includeChanged ? [] : [...changed]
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

export type PublishCookieRecord = () => Promise<boolean>

export async function stageBrowserCookieImport(
  browser: DetectedBrowser,
  partition: string,
  options: CookieImportOptions,
  written: readonly CookieFingerprint[],
  expectedGeneration: number
): Promise<PublishCookieRecord | undefined> {
  const fingerprints = fingerprintsBySite(written)
  const sites = options.sites?.filter((site) => fingerprints.has(site)) ?? [...fingerprints.keys()]
  if (sites.length === 0) {
    return
  }
  const at = Date.now()
  const expectedRecord = await readCookieImportRecord(partition)
  return async () => {
    const published = await recordCookieImport(partition, {
      expectedRecord,
      source: sourceRecord(browser),
      full: options.sites === undefined,
      at,
      sites: siteRecords(fingerprints, sites, () => at),
      expectedGeneration,
      isAuthorized: options.shouldWrite
    })
    if (!published && expectedRecord) {
      // A failed deletion also revokes the revision in memory and retries on the next save.
      await deleteCookieImportRecord(partition, expectedRecord).catch(() => {})
    }
    return published !== null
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

/** Including changed sites only approves changes visible when the refresh started. */
export async function revalidateRefreshSites(
  partition: string,
  plan: CookieRefreshPlan,
  snapshot?: readonly CdpCookie[]
): Promise<readonly string[] | null> {
  const targets = new Set(plan.targets)
  const current = snapshot
    ? fingerprintsBySite(snapshot, targets)
    : await readJarSiteFingerprints(partition, targets)
  if ((await readCookieImportRecord(partition)) !== plan.record) {
    return null
  }
  const now = Date.now() / 1_000
  plan.targets = plan.targets.filter((site) => {
    if (!siteChangedSinceImport(plan.before.get(site) ?? [], current.get(site) ?? [], now)) {
      return true
    }
    plan.keptChangedSites.push(site)
    return false
  })
  return plan.targets
}

/** Finalizes a refresh: classifies refreshed vs up-to-date sites and updates the import record. */
export async function finishCookieRefresh(
  partition: string,
  plan: CookieRefreshPlan,
  imported: BrowserCookieImportResult | null,
  isAuthorized: () => boolean,
  stage: (publish: PublishCookieRecord) => void,
  changes: CookieImportChanges = { written: [], removed: new Set() }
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
  const written = fingerprintsBySite(changes.written)
  const writtenTargets = plan.targets.filter((site) => written.has(site))
  const after = await readJarSiteFingerprints(partition, new Set(plan.targets))
  const incomplete =
    (summary.writeRejectedCookies ?? 0) > 0 ||
    (summary.concurrentChangeSkippedCookies ?? 0) > 0 ||
    summary.warning?.code === 'cookies-undecryptable' ||
    (summary.partitionSkippedCookies ?? 0) > 0
  const changed = new Set(plan.changed)
  const nowSeconds = Date.now() / 1_000
  const updates = new Map<string, CookieFingerprint[]>()
  const refreshed = new Set<string>()
  const diverged = new Set<string>()
  for (const site of plan.targets) {
    const before = plan.before.get(site) ?? []
    const live = after.get(site) ?? []
    const previous = plan.record.sites[site]!.cookies
    const writes = written.get(site)
    if (!writes) {
      if (
        siteChangedSinceImport(previous, live, nowSeconds) ||
        siteChangedSinceImport(before, live, nowSeconds)
      ) {
        diverged.add(site)
      }
      continue
    }
    // Only a complete, explicit replacement accepts a previously changed site's baseline.
    const baseline = changed.has(site) && !incomplete ? before : previous
    const { cookies, landed, removedShadow } = applyConfirmedCookieChanges(
      baseline,
      writes,
      changes.removed,
      live,
      nowSeconds
    )
    if (siteChangedSinceImport(cookies, live, nowSeconds)) {
      diverged.add(site)
    } else if (removedShadow || siteValuesDiffer(before, landed)) {
      refreshed.add(site)
    }
    updates.set(site, cookies)
  }
  const refresh: NonNullable<BrowserCookieImportSummary['refresh']> = {
    refreshedSites: [...refreshed],
    // Failures are counted across the batch, so no unchanged site is provably current.
    upToDateSites: incomplete
      ? []
      : plan.targets.filter((s) => !refreshed.has(s) && !diverged.has(s)),
    keptChangedSites: [...plan.keptChangedSites, ...diverged]
  }
  stage(async () => {
    const published = await recordCookieImport(partition, {
      source: plan.source,
      full: false,
      at: plan.now,
      refreshed:
        refreshed.size > 0 ||
        (refresh.upToDateSites.length > 0 && refresh.keptChangedSites.length === 0),
      sites: siteRecords(updates, writtenTargets, (site) =>
        refreshed.has(site) ? plan.now : (plan.record.sites[site]?.importedAt ?? plan.now)
      ),
      expectedGeneration: plan.generation,
      isAuthorized,
      expectedRecord: plan.record
    })
    if (published) {
      refresh.recordRevision = cookieImportRecordRevision(published)
    }
    return published !== null
  })
  return { ok: true, profileId: '', summary: { ...summary, refresh } }
}
