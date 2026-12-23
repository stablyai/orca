import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { translateMain } from '../../i18n/main-i18n'
import { joinSentences } from '../../../shared/text/sentence-joining'

export function formatCookieWarning(
  result: Extract<BrowserCookieImportResult, { ok: true }>
): string | undefined {
  const { summary } = result
  const warnings: string[] = []
  if (summary.warning?.code === 'cookies-undecryptable') {
    if (summary.warning.reason === 'app-bound-encryption') {
      warnings.push(
        translateMain(
          'browser.import.cookiesAppBound',
          "{{count}} cookies use app-bound encryption and couldn't be decrypted.",
          {
            count: summary.warning.failedCookies,
            defaultValue_one:
              "{{count}} cookie uses app-bound encryption and couldn't be decrypted."
          }
        )
      )
    } else if (summary.warning.reason === 'linux-keyring-unavailable') {
      warnings.push(
        translateMain(
          'browser.import.cookiesKeyringUnavailable',
          "{{count}} cookies couldn't be decrypted because the system keyring was unavailable.",
          {
            count: summary.warning.failedCookies,
            defaultValue_one:
              "{{count}} cookie couldn't be decrypted because the system keyring was unavailable."
          }
        )
      )
    } else {
      warnings.push(
        translateMain(
          'browser.import.cookiesUndecryptable',
          "{{count}} cookies couldn't be decrypted. Make sure the browser is fully closed.",
          {
            count: summary.warning.failedCookies,
            defaultValue_one:
              "{{count}} cookie couldn't be decrypted. Make sure the browser is fully closed."
          }
        )
      )
    }
  }
  if (summary.partitionSkippedCookies && summary.partitionSkippedCookies > 0) {
    warnings.push(
      translateMain(
        'browser.import.cookiesPartitionSkipped',
        '{{count}} cookies had unreadable site partitions and were skipped.',
        {
          count: summary.partitionSkippedCookies,
          defaultValue_one: '{{count}} cookie had an unreadable site partition and was skipped.'
        }
      )
    )
  }
  if (summary.writeRejectedCookies && summary.writeRejectedCookies > 0) {
    warnings.push(
      translateMain(
        'browser.import.cookieWarning.writeRejected',
        "{{count}} cookies couldn't be written to the session.",
        {
          count: summary.writeRejectedCookies,
          defaultValue_one: "{{count}} cookie couldn't be written to the session."
        }
      )
    )
  }
  return warnings.length > 0 ? joinSentences(warnings) : undefined
}
