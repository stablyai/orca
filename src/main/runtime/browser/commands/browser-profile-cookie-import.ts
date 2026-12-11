import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { parseCookieImportSites } from '../../../../shared/browser/cookies/cookie-import-sites'
import type { BrowserProfileImportFromBrowserResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'

export type RuntimeProfileCookieImportParams = {
  profileId: string
  browserFamily: string
  browserProfile?: string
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

  const result = await imp.importCookiesFromBrowser(browser, profile.partition, {
    canReportPartitionSkippedCookies: params.supportsPartitionSkippedCookies === true,
    ...(sites.sites ? { sites: sites.sites } : {})
  })
  if (!result.ok) {
    return result
  }

  const profileName =
    browser.profiles.find((candidate) => candidate.directory === browser.selectedProfile)?.name ??
    browser.selectedProfile
  browserSessionRegistry.updateProfileSource(params.profileId, {
    browserFamily: browser.family,
    profileName,
    importedAt: Date.now()
  })
  return { ...result, profileId: params.profileId, executorRuntimeId: runtimeId }
}
