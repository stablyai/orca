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
import {
  firefoxDisplayLabel,
  isFirefoxCustomProfileId
} from '../../../browser/cookies/sources/firefox-profiles-ini'
import { requestAgentCookieApproval } from '../../../browser/cookies/agent-approval/browser-cookie-agent-approval'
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

  const [det, imp] = await Promise.all([
    import('../../../browser/cookies/sources/browser-cookie-detection'),
    import('../../../browser/cookies/browser-cookie-import')
  ])
  const requestedFamily = resolveBrowserFamilyInput(params.browserFamily)
  let browser = await det.detectInstalledBrowserByFamily(requestedFamily)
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

// The saved name can move to another profile. Keep the directory visible until discovery is approved.
function firefoxRefreshLabel(directory: string, savedName: string): string {
  const id = firefoxDisplayLabel(directory)
  if (!isFirefoxCustomProfileId(directory)) {
    return id
  }
  const name = firefoxDisplayLabel(savedName).trim()
  if (!name || name === id) {
    return id
  }
  return name.replace(/^\d+\. /, '').startsWith(`${id} · `) ? name : `${id} · ${name}`
}

const formatSourceLabel = (family: string, profileName: string | undefined, fallback?: string) => {
  const label = BROWSER_FAMILY_LABELS[family] ?? fallback ?? family
  return profileName ? `${label} (${profileName})` : label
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
  if (params.agentApproval && !browserSessionRegistry.getProfile(params.profileId)) {
    return browserCookieImportFailure('profileNotFound')
  }
  const { refreshBrowserCookies } =
    await import('../../../browser/cookies/refresh/browser-cookie-refresh-targets')
  const result = await refreshBrowserCookies(
    { profileId: params.profileId },
    params.includeChanged === true,
    async () => false,
    params.agentApproval
      ? (partition, source, sites) =>
          requestAgentCookieApproval({
            action: 'refresh',
            partition,
            profileId: params.profileId,
            browserPageId: params.browserPageId,
            sites,
            sourceKey: `${source.browserFamily}\0${source.profileDirectory}`,
            sourceLabel: formatSourceLabel(
              source.browserFamily,
              source.browserFamily === 'firefox'
                ? firefoxRefreshLabel(source.profileDirectory, source.profileName)
                : source.profileName
            )
          })
      : undefined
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
