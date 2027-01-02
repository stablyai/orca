import { countCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import { translate } from '@/i18n/i18n'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import { notifyCookieRefreshSourcesChanged } from '@/lib/browser/cookies/browser-cookie-refresh-events'
import { appStoreActions } from '@/store/actions'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserCookiesImportCategoryResult,
  BrowserDataImportCategoryResults,
  BrowserDataImportRequest,
  BrowserDataImportSelection,
  BrowserHistoryImportCategoryResult
} from '#shared/browser/import/browser-data-import-types'
import type { BrowserCookieImportSummary } from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserImportSourceOption } from '@/lib/browser/cookies/browser-data-import-model'

export class ImportSourceExpiredError extends Error {}

type ImportResults = Omit<BrowserDataImportCategoryResults, 'history' | 'cookies'> & {
  cookies?: BrowserCookiesImportCategoryResult & { siteCount?: number }
  history?: BrowserHistoryImportCategoryResult & { includesUpdates?: boolean }
}

export type RunBrowserDataImportResult = {
  results: ImportResults
  historyMergedCount: number | null
}

function withSiteCount(result: BrowserCookiesImportCategoryResult) {
  const domains = result.summary?.domains
  return domains && result.status !== 'error'
    ? { ...result, siteCount: countCookieImportSites(domains) }
    : result
}

function withCookieFileWarnings(
  result: BrowserCookiesImportCategoryResult
): BrowserCookiesImportCategoryResult {
  if (result.status === 'error' || !result.skippedCookies) {
    return result
  }
  const { summary, warning } = result
  const skipped =
    result.skippedCookies -
    (summary?.partitionSkippedCookies ?? 0) -
    (summary?.writeRejectedCookies ?? 0) -
    (summary?.googleCookiesSkipped ?? 0)
  const message = [
    warning,
    skipped > 0 &&
      translate(
        'auto.lib.browser.cookie.import.toast.cookiesSkipped',
        '{{value0}} cookies skipped.',
        {
          value0: skipped,
          count: skipped,
          defaultValue_one: '{{value0}} cookie skipped.'
        }
      ),
    summary?.googleCookiesSkipped &&
      translate(
        'auto.lib.browser.cookie.import.toast.googleCookiesSkippedLocal',
        'Google cookies were not imported. Open a browser in Orca with this profile, then sign into Google.'
      )
  ]
    .filter(Boolean)
    .join(' ')
  return message ? { ...result, status: 'warning', warning: message } : result
}

function summarizeCookieWarning(summary: BrowserCookieImportSummary): string | undefined {
  const parts: string[] = []
  if (summary.warning?.code === 'cookies-undecryptable') {
    parts.push(
      translate(
        'browser.import.cookieWarning.undecryptable',
        "{{count}} cookies couldn't be decrypted. Try closing the browser or importing a cookie file.",
        {
          count: summary.warning.failedCookies,
          defaultValue_one:
            "{{count}} cookie couldn't be decrypted. Try closing the browser or importing a cookie file."
        }
      )
    )
  }
  if (summary.partitionSkippedCookies && summary.partitionSkippedCookies > 0) {
    parts.push(
      translate(
        'browser.import.cookieWarning.partitionSkipped',
        '{{count}} cookies had unreadable site partitions.',
        {
          count: summary.partitionSkippedCookies,
          defaultValue_one: '{{count}} cookie had an unreadable site partition.'
        }
      )
    )
  }
  if (summary.writeRejectedCookies && summary.writeRejectedCookies > 0) {
    parts.push(
      translate(
        'browser.import.cookieWarning.writeRejected',
        "{{count}} cookies couldn't be written to the session.",
        {
          count: summary.writeRejectedCookies,
          defaultValue_one: "{{count}} cookie couldn't be written to the session."
        }
      )
    )
  }
  return parts.length > 0 ? parts.join(' ') : undefined
}

/** Runs selected import categories; paired remote runtime hosts route cookies through the store. */
export async function runBrowserDataImport(args: {
  profileId: string
  option: BrowserImportSourceOption
  categoriesToRun: BrowserDataImportSelection
  existingResults: ImportResults | null
  existingHistoryMergedCount: number | null
  pageRoute?: BrowserPageCookieImportRoute
  sshTargetId?: string
  cookiesOnlyRemote: boolean
  runId: string
  extensionIds?: string[]
  sourceStep?: BrowserDataImportRequest['sourceStep']
  /** Registrable domains to import cookies for; undefined imports every site. */
  sites?: readonly string[]
}): Promise<RunBrowserDataImportResult> {
  const merged: ImportResults = args.existingResults ? { ...args.existingResults } : {}
  let nextHistoryMerged = args.existingHistoryMergedCount

  if (args.cookiesOnlyRemote) {
    if (!args.categoriesToRun.cookies) {
      return { results: merged, historyMergedCount: nextHistoryMerged }
    }
    const cookieRes = await appStoreActions.importCookiesFromBrowser(
      args.profileId,
      args.option.browserFamily,
      args.option.profileDirectory,
      args.pageRoute,
      args.sites,
      args.option.machine
    )
    if (!cookieRes.ok && cookieRes.reasonCode === 'sourceMachineChanged') {
      // A Retry would repeat the stale source, so the dialog goes back to choosing.
      throw new Error(browserCookieImportFailureText(cookieRes))
    }
    if (cookieRes.ok) {
      const warning = summarizeCookieWarning(cookieRes.summary)
      const failedAll = cookieRes.summary.importedCookies === 0 && warning !== undefined
      merged.cookies = withSiteCount({
        status: failedAll ? 'error' : warning ? 'warning' : 'success',
        importedCookies: cookieRes.summary.importedCookies,
        skippedCookies: cookieRes.summary.skippedCookies,
        summary: cookieRes.summary,
        ...(failedAll ? { error: warning } : warning ? { warning } : {})
      })
    } else {
      merged.cookies = {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        // Advice such as "Grant Full Disk Access" is for the machine whose browser was read.
        error:
          cookieRes.onServer || cookieRes.executionMachine === 'remote'
            ? translate('browser.import.errorOnHost', 'On {{host}}: {{error}}', {
                host: cookieRes.executionHostLabel,
                error: browserCookieImportFailureText(cookieRes)
              })
            : browserCookieImportFailureText(cookieRes)
      }
    }
    return { results: merged, historyMergedCount: nextHistoryMerged }
  }

  const response = await window.api.browser.sessionImportDataFromBrowser({
    profileId: args.profileId,
    browserFamily: args.option.browserFamily,
    browserProfile: args.option.profileDirectory,
    ...(args.sshTargetId ? { sshTargetId: args.sshTargetId } : {}),
    categories: args.categoriesToRun,
    runId: args.runId,
    ...(args.sourceStep ? { sourceStep: args.sourceStep } : {}),
    extensionIds: args.extensionIds,
    ...(args.sites && args.categoriesToRun.cookies ? { sites: [...args.sites] } : {})
  })
  if (!response.ok) {
    if (response.reasonCode === 'importSourceExpired') {
      throw new ImportSourceExpiredError(response.reason)
    }
    throw new Error(browserCookieImportFailureText(response))
  }

  if (response.categories.passwords) {
    merged.passwords = response.categories.passwords
  }
  if (response.categories.cookies) {
    const cookies =
      args.option.browserFamily === 'file'
        ? withCookieFileWarnings(response.categories.cookies)
        : response.categories.cookies
    merged.cookies =
      cookies.status === 'error' && cookies.reasonCode
        ? {
            ...cookies,
            error: browserCookieImportFailureText({
              reason: cookies.error ?? '',
              reasonCode: cookies.reasonCode,
              reasonParams: cookies.reasonParams,
              reasonDetail: cookies.reasonDetail
            })
          }
        : withSiteCount(cookies)
    if (cookies.status !== 'error') {
      appStoreActions.recordFeatureInteraction?.('cookie-import')
      void appStoreActions.fetchBrowserSessionProfiles().catch(() => {})
      notifyCookieRefreshSourcesChanged()
    }
  }
  if (response.categories.history) {
    const { entries, ...historySummary } = response.categories.history
    const merge = entries && appStoreActions.mergeBrowserHistoryEntries(entries)
    nextHistoryMerged = merge?.count ?? null
    // Keep only the summary in the dialog after merging up to 1,000 history rows.
    merged.history = { ...historySummary, includesUpdates: merge?.includesUpdates }
  }
  if (response.categories.extensions) {
    merged.extensions = response.categories.extensions
  }

  return { results: merged, historyMergedCount: nextHistoryMerged }
}
