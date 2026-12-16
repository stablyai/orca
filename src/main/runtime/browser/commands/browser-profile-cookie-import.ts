import type { BrowserCookieRefreshOptions } from '../../../../shared/browser/cookies/browser-cookie-refresh'
import {
  recordedRefreshSites,
  type CookieImportRecord
} from '../../../browser/cookies/refresh/cookie-import-record-model'
import { isBrowserCookieShuttingDown } from '../../../browser/cookies/session-restore/browser-cookie-shutdown-signal'
import { BROWSER_FAMILY_LABELS } from '../../../../shared/browser/browser-family-labels'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import {
  MAX_AGENT_COOKIE_IMPORT_SITES,
  parseCookieImportSites
} from '../../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserProfileImportFromBrowserResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { requestAgentCookieApproval } from '../../../browser/cookies/agent-approval/browser-cookie-agent-approval'
import {
  cookieImportRecordRevision,
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'

export type RuntimeProfileCookieImportParams = {
  profileId: string
  browserFamily: string
  browserProfile?: string
  browserPageId?: string
  agentApproval?: true
  supportsPartitionSkippedCookies?: true
  sites?: string[]
}

/** A host's own import: its browsers into its profile's jar, for paired clients and the CLI. */
export async function importCookiesIntoRuntimeProfile(
  params: RuntimeProfileCookieImportParams,
  runtimeId: string
): Promise<BrowserProfileImportFromBrowserResult> {
  const profile = browserSessionRegistry.getProfile(params.profileId)
  if (!profile) {
    return browserCookieImportFailure('profileNotFound')
  }
  const expectedGeneration = readCookieImportPartitionGeneration(profile.partition)
  if (isCookiePartitionClearing(profile.partition)) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const sites = parseCookieImportSites(params.sites)
  if (!sites.ok) {
    return { ok: false, reason: sites.reason }
  }
  if (params.agentApproval && (!sites.sites || sites.sites.length === 0)) {
    return {
      ok: false,
      reason: `Agents must pass --domain (up to ${MAX_AGENT_COOKIE_IMPORT_SITES} sites) to import cookies.`
    }
  }
  if (params.agentApproval && sites.sites && sites.sites.length > MAX_AGENT_COOKIE_IMPORT_SITES) {
    return {
      ok: false,
      reason: `Agents can import at most ${MAX_AGENT_COOKIE_IMPORT_SITES} sites at once.`
    }
  }
  if (
    params.browserProfile &&
    (/[/\\]/.test(params.browserProfile) || params.browserProfile.includes('..'))
  ) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }

  const [det, imp] = await Promise.all([
    import('../../../browser/cookies/sources/browser-cookie-detection'),
    import('../../../browser/cookies/browser-cookie-import')
  ])
  const browsers = await det.detectInstalledBrowsers()
  let browser = browsers.find((candidate) => candidate.family === params.browserFamily)
  if (!browser) {
    return browserCookieImportFailure('browserNotFound')
  }

  if (params.browserProfile && params.browserProfile !== browser.selectedProfile) {
    const reselected = await det.selectBrowserProfile(browser, params.browserProfile)
    if (!reselected) {
      return browserCookieImportFailure('browserProfileDatabaseMissing', {
        profile: params.browserProfile
      })
    }
    browser = reselected
  }

  const profileName =
    browser.profiles.find((candidate) => candidate.directory === browser.selectedProfile)?.name ??
    browser.selectedProfile
  if (params.agentApproval && sites.sites) {
    const approval = await requestAgentCookieApproval({
      action: 'import',
      partition: profile.partition,
      profileId: profile.id,
      browserPageId: params.browserPageId,
      sites: sites.sites,
      sourceKey: `${browser.family}\0${browser.selectedProfile}`,
      sourceLabel: formatSourceLabel(browser.family, profileName, browser.label)
    })
    if (!approval.approved) {
      return { ok: false, reasonCode: 'notAuthorized', reason: approval.reason }
    }
  }

  const result = await imp.importCookiesFromBrowser(browser, profile.partition, {
    canReportPartitionSkippedCookies: params.supportsPartitionSkippedCookies === true,
    expectedGeneration,
    ...(sites.sites ? { sites: sites.sites } : {})
  })
  if (!result.ok) {
    return result
  }
  if (browserSessionRegistry.profileIdForPartition(profile.partition) !== params.profileId) {
    return browserCookieImportFailure('profileNotFound')
  }
  if (
    isBrowserCookieShuttingDown() ||
    isCookiePartitionClearing(profile.partition) ||
    readCookieImportPartitionGeneration(profile.partition) !== expectedGeneration
  ) {
    return { ok: false, reason: 'Import was canceled.' }
  }

  return { ...result, profileId: params.profileId, executorRuntimeId: runtimeId }
}

const formatSourceLabel = (family: string, profileName: string | undefined, fallback?: string) => {
  const label = BROWSER_FAMILY_LABELS[family] ?? fallback ?? family
  return profileName ? `${label} (${profileName})` : label
}

export type RuntimeProfileCookieRefreshParams = BrowserCookieRefreshOptions & {
  profileId: string
  includeChanged?: boolean
  browserPageId?: string
  agentApproval?: true
}

/** A host's own refresh: re-reads previously imported sites, with page approval for agents. */
export async function refreshCookiesInRuntimeProfile(
  params: RuntimeProfileCookieRefreshParams,
  runtimeId: string
): Promise<BrowserProfileImportFromBrowserResult> {
  const profile = browserSessionRegistry.getProfile(params.profileId)
  if (!profile) {
    return browserCookieImportFailure('profileNotFound')
  }
  const expectedGeneration = readCookieImportPartitionGeneration(profile.partition)
  if (isCookiePartitionClearing(profile.partition) || isBrowserCookieShuttingDown()) {
    return browserCookieImportFailure('noRefreshSource')
  }
  let approvedRecord: CookieImportRecord | undefined
  if (params.agentApproval) {
    const { readCookieImportRecord } =
      await import('../../../browser/cookies/refresh/browser-cookie-import-record')
    const record = await readCookieImportRecord(profile.partition)
    if (!record || cookieImportRecordRevision(record) !== params.recordRevision) {
      return browserCookieImportFailure('noRefreshSource')
    }
    approvedRecord = record
    const sites = recordedRefreshSites(record, params.changedSites)
    if (sites.length > 0) {
      const approval = await requestAgentCookieApproval({
        action: 'refresh',
        partition: profile.partition,
        profileId: profile.id,
        browserPageId: params.browserPageId,
        sites,
        sourceKey: `${record.source.browserFamily}\0${record.source.profileDirectory}`,
        sourceLabel: formatSourceLabel(record.source.browserFamily, record.source.profileName)
      })
      if (!approval.approved) {
        return { ok: false, reasonCode: 'notAuthorized', reason: approval.reason }
      }
      if (
        isBrowserCookieShuttingDown() ||
        isCookiePartitionClearing(profile.partition) ||
        readCookieImportPartitionGeneration(profile.partition) !== expectedGeneration
      ) {
        return browserCookieImportFailure('noRefreshSource')
      }
    }
  }
  const { refreshBrowserCookies } =
    await import('../../../browser/cookies/refresh/browser-cookie-refresh-targets')
  const result = await refreshBrowserCookies(
    { profileId: params.profileId },
    params,
    async () => false,
    { partition: profile.partition, generation: expectedGeneration, approvedRecord }
  )
  return result?.ok
    ? { ...result, executorRuntimeId: runtimeId }
    : (result ?? browserCookieImportFailure('noRefreshSource'))
}
