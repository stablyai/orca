import { BROWSER_FAMILY_LABELS } from '../../../../shared/browser/browser-family-labels'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import {
  MAX_AGENT_COOKIE_IMPORT_SITES,
  parseCookieImportSites
} from '../../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserProfileImportFromBrowserResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserCookieImportSelection } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { requestAgentCookieApproval } from '../../../browser/cookies/agent-approval/browser-cookie-agent-approval'
import { importCookiesIntoBrowserProfile } from '../../../browser/cookies/imports/browser-profile-cookie-import'
import {
  resolveBrowserImportSelection,
  resolveCookieImportBrowser
} from '../../../browser/cookies/sources/resolve-cookie-import-browser'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'

export type RuntimeProfileCookieImportParams = {
  profileId: string
  browserPageId?: string
  agentApproval?: true
  supportsPartitionSkippedCookies?: true
  sites?: string[]
} & BrowserCookieImportSelection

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
    'browserProfile' in params &&
    params.browserProfile &&
    (/[/\\]/.test(params.browserProfile) || params.browserProfile.includes('..'))
  ) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }

  if (params.agentApproval && sites.sites) {
    // Approval names the source before any write; the import's admission re-validates a refresh token.
    const selection = resolveBrowserImportSelection(params, profile.source)
    const browser = 'reason' in selection ? selection : await resolveCookieImportBrowser(selection)
    if ('reason' in browser) {
      return browser
    }
    const approval = await requestAgentCookieApproval({
      action: 'import',
      partition: profile.partition,
      profileId: profile.id,
      browserPageId: params.browserPageId,
      sites: sites.sites,
      sourceKey: `${browser.family}\0${browser.selectedProfile}`,
      sourceLabel: formatSourceLabel(
        browser.family,
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name,
        browser.label
      )
    })
    if (!approval.approved) {
      return { ok: false, reasonCode: 'notAuthorized', reason: approval.reason }
    }
  }

  const { browserCookieImportSource } =
    await import('../../../browser/cookies/route-partition/browser-route-partition-cookie-import')
  const result = await importCookiesIntoBrowserProfile(profile, (previous) =>
    browserCookieImportSource(
      {
        ...params,
        cookieImportOptions: {
          canReportPartitionSkippedCookies: params.supportsPartitionSkippedCookies === true,
          ...(sites.sites ? { sites: sites.sites } : {})
        }
      },
      previous
    )
  )
  if (!result.ok) {
    return result
  }

  return { ...result, profileId: params.profileId, executorRuntimeId: runtimeId }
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
  if (params.agentApproval) {
    const profile = browserSessionRegistry.getProfile(params.profileId)
    if (!profile) {
      return browserCookieImportFailure('profileNotFound')
    }
    const { readCookieImportRecord } =
      await import('../../../browser/cookies/refresh/browser-cookie-import-record')
    const record = await readCookieImportRecord(profile.partition)
    if (!record) {
      return browserCookieImportFailure('noRefreshSource')
    }
    const sites = Object.keys(record.sites)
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
    }
  }
  const { refreshBrowserCookies } =
    await import('../../../browser/cookies/refresh/browser-cookie-refresh-targets')
  const result = await refreshBrowserCookies(
    { profileId: params.profileId },
    params.includeChanged === true,
    async () => false
  )
  return result?.ok
    ? { ...result, executorRuntimeId: runtimeId }
    : (result ?? browserCookieImportFailure('noRefreshSource'))
}
