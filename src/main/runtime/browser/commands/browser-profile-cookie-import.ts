import { browserCallLifetime } from '../../rpc/callers/active-call'
import { firefoxSourceLabel } from '../../../../shared/browser/import/firefox-profile-labels'
import {
  BROWSER_FAMILY_LABELS,
  resolveBrowserFamilyInput
} from '../../../../shared/browser/browser-family-labels'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import {
  MAX_AGENT_COOKIE_IMPORT_SITES,
  parseCookieImportSites
} from '../../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserProfileImportFromBrowserResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { requestAgentCookieApproval } from '../../../browser/cookies/agent-approval/browser-cookie-agent-approval'
import type { CookieRefreshApproval } from '../../../browser/cookies/imports/cookie-import-contracts'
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

  const [installed, det, imp] = await Promise.all([
    import('../../../browser/cookies/sources/installed-browser-detection'),
    import('../../../browser/cookies/sources/browser-cookie-detection'),
    import('../../../browser/cookies/browser-cookie-import')
  ])
  const requestedFamily = resolveBrowserFamilyInput(params.browserFamily)
  const browsers = await installed.detectInstalledBrowsers()
  let browser = browsers.find((candidate) => candidate.family === requestedFamily)
  if (!browser) {
    return browserCookieImportFailure('browserNotFound')
  }
  if (browser.privacyDenied) {
    return browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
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
      sourceLabel: formatSourceLabel(
        browser.family,
        profileName,
        browser.selectedProfile,
        browser.label
      )
    })
    if (!approval.approved) {
      return { ok: false, reasonCode: 'notAuthorized', reason: approval.reason }
    }
  }

  browserCallLifetime()?.throwIfAborted()
  const result = await imp.importCookiesFromBrowser(browser, profile.partition, {
    canReportPartitionSkippedCookies: params.supportsPartitionSkippedCookies === true,
    ...(sites.sites ? { sites: sites.sites } : {})
  })
  if (!result.ok) {
    return result
  }

  browserSessionRegistry.updateProfileSource(params.profileId, {
    browserFamily: browser.family,
    profileName,
    importedAt: Date.now()
  })
  return { ...result, profileId: params.profileId, executorRuntimeId: runtimeId }
}

const formatSourceLabel = (
  family: string,
  profileName: string | undefined,
  directory: string,
  fallback?: string
) => {
  const label = BROWSER_FAMILY_LABELS[family] ?? fallback ?? family
  const source = family === 'firefox' ? firefoxSourceLabel(directory, profileName) : profileName
  return source ? `${label} (${source})` : label
}

/** A host's own refresh: re-reads previously imported sites, with page approval for agents. */
export async function refreshCookiesInRuntimeProfile(
  params: {
    profileId: string
    includeChanged?: boolean
    browserPageId?: string
    agentApproval?: true
  },
  runtimeId: string
): Promise<BrowserProfileImportFromBrowserResult> {
  let approval: CookieRefreshApproval | undefined
  if (params.agentApproval) {
    const profile = browserSessionRegistry.getProfile(params.profileId)
    if (!profile) {
      return browserCookieImportFailure('profileNotFound')
    }
    const { partition } = profile
    const { readCookieImportRecord, readCookieImportPartitionGeneration } =
      await import('../../../browser/cookies/refresh/browser-cookie-import-record')
    const generation = readCookieImportPartitionGeneration(partition)
    const record = await readCookieImportRecord(partition)
    const sites = record ? Object.keys(record.sites) : []
    if (!record || sites.length === 0) {
      return browserCookieImportFailure('noRefreshSource')
    }
    const { browserFamily, profileDirectory, profileName } = record.source
    const decision = await requestAgentCookieApproval({
      action: 'refresh',
      partition,
      profileId: profile.id,
      browserPageId: params.browserPageId,
      sites,
      sourceKey: `${browserFamily}\0${profileDirectory}`,
      sourceLabel: formatSourceLabel(browserFamily, profileName, profileDirectory)
    })
    if (!decision.approved) {
      return { ok: false, reasonCode: 'notAuthorized', reason: decision.reason }
    }
    approval = { partition, generation, browserFamily, profileDirectory, sites }
  }
  const { refreshBrowserCookies } =
    await import('../../../browser/cookies/refresh/browser-cookie-refresh-targets')
  browserCallLifetime()?.throwIfAborted()
  const result = await refreshBrowserCookies(
    { profileId: params.profileId },
    params.includeChanged === true,
    async () => false,
    approval
  )
  return result?.ok
    ? { ...result, executorRuntimeId: runtimeId }
    : (result ?? browserCookieImportFailure('noRefreshSource'))
}

export function setDefaultRuntimeBrowserProfile(profileId: string | null) {
  const p = browserSessionRegistry.setDefaultProfile(profileId)
  if (!p) {
    throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
  }
  const defaultProfileId = browserSessionRegistry.getDefaultProfileId()
  return { defaultProfileId, profileId: p.id, profileLabel: p.label }
}
