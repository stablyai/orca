import { translate } from '@/i18n/i18n'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import {
  concurrentCookieChangeWarning,
  serverCookieDecryptionWarning
} from '@/lib/browser/cookies/browser-cookie-import-toast'
import { notifyCookieRefreshSourcesChanged } from '@/lib/browser/cookies/browser-cookie-refresh-events'
import { appStoreActions } from '@/store/actions'
import type { BrowserCookieImportHost } from '@/store/slices/browser/profiles/browser-profile-slice-contract'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserCookiesImportCategoryResult,
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection
} from '../../../../../shared/browser/import/browser-data-import-types'
import type { BrowserCookieImportSummary } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserImportSourceOption } from './browser-data-import-model'

export type RunBrowserDataImportResult = {
  results: BrowserDataImportCategoryResults
  historyMergedCount: number | null
}

function summarizeCookieWarning(
  summary: BrowserCookieImportSummary,
  machine: BrowserCookieImportHost['machine']
): string | undefined {
  const parts: string[] = []
  if (summary.warning?.code === 'cookies-undecryptable') {
    parts.push(
      machine === 'remote'
        ? serverCookieDecryptionWarning(summary.warning)
        : translate(
            'browser.import.cookieWarning.undecryptable',
            "{{count}} cookies couldn't be decrypted. Try closing the browser or importing a cookie file.",
            { count: summary.warning.failedCookies }
          )
    )
  }
  if (summary.partitionSkippedCookies && summary.partitionSkippedCookies > 0) {
    parts.push(
      translate(
        'browser.import.cookieWarning.partitionSkipped',
        '{{count}} cookies had unreadable site partitions.',
        { count: summary.partitionSkippedCookies }
      )
    )
  }
  const concurrentChanges = concurrentCookieChangeWarning(summary)
  if (concurrentChanges) {
    parts.push(concurrentChanges)
  }
  if (summary.writeRejectedCookies && summary.writeRejectedCookies > 0) {
    parts.push(
      translate(
        'browser.import.cookieWarning.writeRejected',
        "{{count}} cookies couldn't be written to the session.",
        { count: summary.writeRejectedCookies }
      )
    )
  }
  return parts.length > 0 ? parts.join(' ') : undefined
}

/** Keep the entire approved route and source for Retry. */
export type BrowserImportRun = {
  profileId: string
  option: BrowserImportSourceOption
  detectedHost: BrowserCookieImportHost | null
  pageRoute?: BrowserPageCookieImportRoute
  sshTargetId?: string
  cookiesOnlyRemote: boolean
  sites?: readonly string[]
}

export async function runBrowserDataImport(
  args: BrowserImportRun & {
    categoriesToRun: BrowserDataImportSelection
    existingResults: BrowserDataImportCategoryResults | null
    existingHistoryMergedCount: number | null
  }
): Promise<RunBrowserDataImportResult> {
  const merged: BrowserDataImportCategoryResults = args.existingResults
    ? { ...args.existingResults }
    : {}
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
      args.detectedHost
    )
    if (cookieRes.ok) {
      const warning = summarizeCookieWarning(cookieRes.summary, cookieRes.executionMachine)
      const failedAll = cookieRes.summary.importedCookies === 0 && warning !== undefined
      merged.cookies = {
        status: failedAll ? 'error' : warning ? 'warning' : 'success',
        importedCookies: cookieRes.summary.importedCookies,
        skippedCookies: cookieRes.summary.skippedCookies,
        summary: cookieRes.summary,
        ...(failedAll ? { error: warning } : warning ? { warning } : {})
      }
    } else {
      merged.cookies = {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        error: browserCookieImportFailureText(cookieRes)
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
    ...(args.sites && args.categoriesToRun.cookies ? { sites: [...args.sites] } : {})
  })
  if (!response.ok) {
    throw new Error(response.reason)
  }

  if (response.categories.passwords) {
    merged.passwords = response.categories.passwords
  }
  if (response.categories.cookies) {
    const cookies: BrowserCookiesImportCategoryResult = response.categories.cookies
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
        : cookies
    if (cookies.status !== 'error') {
      appStoreActions.recordFeatureInteraction?.('cookie-import')
      void appStoreActions.fetchBrowserSessionProfiles().catch(() => {})
      notifyCookieRefreshSourcesChanged()
    }
  }
  if (response.categories.history) {
    const { entries, ...historySummary } = response.categories.history
    if (entries) {
      nextHistoryMerged = appStoreActions.mergeBrowserHistoryEntries(entries)
    }
    // Drop the raw entries array after merging into Zustand so dialog state does not retain 1,000 rows.
    merged.history = historySummary
  }
  if (response.categories.extensions) {
    merged.extensions = response.categories.extensions
  }

  return { results: merged, historyMergedCount: nextHistoryMerged }
}
