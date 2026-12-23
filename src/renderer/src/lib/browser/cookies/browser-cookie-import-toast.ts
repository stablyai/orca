import { toast } from 'sonner'
import type { BrowserCookieImportSummary } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { isHandledWireDiscriminant } from '../../../../../shared/rpc-contract/handled-wire-discriminant'
import { joinSentences } from '../../../../../shared/text/sentence-joining'
import { translate } from '@/i18n/i18n'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'

type CookieImportWarning = NonNullable<BrowserCookieImportSummary['warning']>
type CookieImportWarningCode = CookieImportWarning['code']
type UndecryptableReason = Extract<CookieImportWarning, { code: 'cookies-undecryptable' }>['reason']

// RPC can carry newer reason/code values; guard at runtime and use union-keyed Records to make newly known values fail typecheck (#14683).
const HANDLED_WARNING_CODES: Record<CookieImportWarningCode, true> = {
  'cookies-undecryptable': true
}

const HANDLED_UNDECRYPTABLE_REASONS: Record<UndecryptableReason, true> = {
  'app-bound-encryption': true,
  'linux-keyring-unavailable': true,
  unknown: true
}

function formatCookieImportWarning(warning: CookieImportWarning): string {
  const code: unknown = warning.code
  if (!isHandledWireDiscriminant(code, HANDLED_WARNING_CODES)) {
    return translate(
      'auto.lib.browser.cookie.import.toast.unrecognizedWarning',
      'The cookie import finished with a warning this version of Orca does not recognize. Update Orca to see the details, then check this profile before relying on its cookies.'
    )
  }
  switch (warning.code) {
    case 'cookies-undecryptable': {
      const reason: unknown = warning.reason
      if (!isHandledWireDiscriminant(reason, HANDLED_UNDECRYPTABLE_REASONS)) {
        return translate(
          'auto.lib.browser.cookie.import.toast.undecryptableUnrecognizedReason',
          '{{value0}} cookies could not be decrypted and were skipped for a reason this version of Orca does not recognize. Update Orca to see the details, then try the import again.',
          {
            value0: warning.failedCookies,
            count: warning.failedCookies,
            defaultValue_one:
              '{{value0}} cookie could not be decrypted and was skipped for a reason this version of Orca does not recognize. Update Orca to see the details, then try the import again.'
          }
        )
      }
      switch (warning.reason) {
        case 'app-bound-encryption':
          return warning.otherFailedCookies
            ? translate(
                'auto.lib.browser.cookie.import.toast.undecryptableAppBoundMixed',
                "Orca cannot decrypt {{value0}} of this browser's cookies because they use app-bound encryption; {{value1}} more could not be decrypted for another reason. You can import cookies from a file using “From File…”.",
                { value0: warning.failedCookies, value1: warning.otherFailedCookies }
              )
            : translate(
                'auto.lib.browser.cookie.import.toast.undecryptableAppBound',
                "Orca cannot decrypt {{value0}} of this browser's cookies because they use app-bound encryption. You can import cookies from a file using “From File…”.",
                { value0: warning.failedCookies }
              )
        case 'linux-keyring-unavailable':
          if (warning.keyringFailure) {
            const values = {
              browser: warning.keyringFailure.browser,
              count: warning.failedCookies
            }
            let message: string | undefined
            switch (warning.keyringFailure.cause) {
              case 'secret-tool-missing':
                message = translate(
                  'auto.lib.browser.cookie.import.toast.secretToolMissing',
                  "Orca couldn't read {{count}} of {{browser}}'s encrypted cookies because secret-tool isn't installed. Install libsecret-tools (or your distribution's equivalent) and import again.",
                  values
                )
                break
              case 'keyring-locked':
                message = translate(
                  'auto.lib.browser.cookie.import.toast.cookieKeyLocked',
                  "Orca couldn't read {{count}} of {{browser}}'s encrypted cookies because access to the system keyring was locked or denied. Unlock your login keyring, allow access if prompted, and import again.",
                  values
                )
                break
              case 'key-unavailable':
                message = translate(
                  'auto.lib.browser.cookie.import.toast.cookieKeyUnavailable',
                  "Orca couldn't read {{count}} of {{browser}}'s encrypted cookies because the cookie encryption key couldn't be read. Try importing again, import cookies using “From File…”, or sign in directly in Orca.",
                  values
                )
                break
            }
            if (message) {
              return warning.otherFailedCookies
                ? joinSentences([
                    message,
                    translate(
                      'auto.lib.browser.cookie.import.toast.otherUndecryptableCookies',
                      '{{count}} more cookies could not be decrypted for another reason.',
                      {
                        count: warning.otherFailedCookies,
                        defaultValue_one:
                          '{{count}} more cookie could not be decrypted for another reason.'
                      }
                    )
                  ])
                : message
            }
          }
          return warning.otherFailedCookies
            ? translate(
                'auto.lib.browser.cookie.import.toast.undecryptableKeyringMixed',
                '{{value0}} cookies could not be decrypted because the system keyring was unavailable; {{value1}} more could not be decrypted for another reason. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.',
                {
                  value0: warning.failedCookies,
                  value1: warning.otherFailedCookies,
                  count: warning.failedCookies,
                  defaultValue_one:
                    '{{value0}} cookie could not be decrypted because the system keyring was unavailable; {{value1}} more could not be decrypted for another reason. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.'
                }
              )
            : translate(
                'auto.lib.browser.cookie.import.toast.undecryptableKeyring',
                '{{value0}} cookies could not be decrypted because the system keyring was unavailable. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.',
                {
                  value0: warning.failedCookies,
                  count: warning.failedCookies,
                  defaultValue_one:
                    '{{value0}} cookie could not be decrypted because the system keyring was unavailable. Unlock your login keyring (or install a Secret Service provider such as gnome-keyring) and import again.'
                }
              )
        case 'unknown':
          return translate(
            'auto.lib.browser.cookie.import.toast.undecryptableUnknown',
            '{{value0}} cookies could not be decrypted and were skipped. Close the source browser completely and try the import again.',
            {
              value0: warning.failedCookies,
              count: warning.failedCookies,
              defaultValue_one:
                '{{value0}} cookie could not be decrypted and was skipped. Close the source browser completely and try the import again.'
            }
          )
      }
    }
  }
}

// Match store execution results directly; client means this desktop, remote means the paired runtime.
export type BrowserCookieImportExecution = {
  executionHostId: string
  executionHostLabel: string
  executionMachine: 'client' | 'remote'
  executionRemoteEnvironment: boolean
}

function isSshPageImport(execution: BrowserCookieImportExecution): boolean {
  return parseExecutionHostId(execution.executionHostId)?.kind === 'ssh'
}

// Remote imports may run on either machine; identify where cookies were read and stored in the toast.
function cookieImportLocationDescription(execution: BrowserCookieImportExecution): string | null {
  if (!execution.executionRemoteEnvironment) {
    return null
  }
  // An SSH page's jar belongs to its host, not to one workspace.
  if (isSshPageImport(execution)) {
    return translate('browser.cookieImport.sshPage.stored', 'Saved for {{host}}.', {
      host: execution.executionHostLabel
    })
  }
  return execution.executionMachine === 'client'
    ? translate(
        'auto.lib.browser.cookie.import.toast.locationClientHosted',
        'Saved on this device for {{value0}}.',
        { value0: execution.executionHostLabel }
      )
    : translate(
        'auto.lib.browser.cookie.import.toast.locationRemoteHost',
        'Read and saved on {{value0}}.',
        { value0: execution.executionHostLabel }
      )
}

// Sign-in must use the populated jar: the named workspace remotely, any Orca browser locally; client-hosted pages stay on this desktop.
function googleCookiesSkippedMessage(execution: BrowserCookieImportExecution): string {
  if (isSshPageImport(execution)) {
    return translate(
      'browser.cookieImport.sshPage.googleCookiesSkipped',
      'Google cookies were not imported. Open a page that browses through {{host}}, then sign into Google.',
      { host: execution.executionHostLabel }
    )
  }
  if (!execution.executionRemoteEnvironment) {
    return translate(
      'auto.lib.browser.cookie.import.toast.googleCookiesSkippedLocal',
      'Google cookies were not imported. Open a browser in Orca with this profile, then sign into Google.'
    )
  }
  if (execution.executionMachine === 'client') {
    return translate(
      'auto.lib.browser.cookie.import.toast.googleCookiesSkippedClientHosted',
      'Google cookies were not imported. Open a browser tab in the {{value0}} workspace with this profile — it opens on this device — then sign into Google.',
      { value0: execution.executionHostLabel }
    )
  }
  // Use a new key so an older googleCookiesSkipped catalog entry cannot override revised copy.
  return translate(
    'auto.lib.browser.cookie.import.toast.googleCookiesSkippedRemoteWorkspace',
    'Google cookies were not imported. Open a browser tab in the {{value0}} workspace with this profile, then sign into Google.',
    { value0: execution.executionHostLabel }
  )
}

// Skipped partitioned cookies are not downgraded to unpartitioned; warn about loss beyond the success count (STA-4300).
function partitionSkippedImportMessage(summary: BrowserCookieImportSummary): string | null {
  if (!summary.partitionSkippedCookies) {
    return null
  }
  const breakdown = summary.partitionSkipBreakdown
  if (
    breakdown &&
    Number.isSafeInteger(summary.partitionSkippedCookies) &&
    Number.isSafeInteger(breakdown.unreadableCookies) &&
    breakdown.unreadableCookies > 0 &&
    Number.isSafeInteger(breakdown.preservedRelatedCookies) &&
    breakdown.preservedRelatedCookies >= 0 &&
    breakdown.unreadableCookies + breakdown.preservedRelatedCookies ===
      summary.partitionSkippedCookies
  ) {
    return translate(
      'auto.lib.browser.cookie.import.toast.partitionSkippedCounts',
      'Cookies with unreadable site partitions: {{value0}}. Related cookies also skipped: {{value1}}. Check these sites in this profile before signing in again.',
      { value0: breakdown.unreadableCookies, value1: breakdown.preservedRelatedCookies }
    )
  }
  return translate(
    'auto.lib.browser.cookie.import.toast.partitionSkipped',
    '{{value0}} cookies were not imported because their site-partition could not be read. Sign in to those sites again in Orca.',
    {
      value0: summary.partitionSkippedCookies,
      count: summary.partitionSkippedCookies,
      defaultValue_one:
        '{{value0}} cookie was not imported because its site-partition could not be read. Sign in to that site again in Orca.'
    }
  )
}

export function browserCookieImportSummaryNotes(
  summary: BrowserCookieImportSummary,
  execution: BrowserCookieImportExecution
): {
  warningNote: string | null
  partitionNote: string | null
  googleNote: string | null
  locationNote: string | null
} {
  return {
    warningNote: summary.warning ? formatCookieImportWarning(summary.warning) : null,
    partitionNote: partitionSkippedImportMessage(summary),
    googleNote: summary.googleCookiesSkipped ? googleCookiesSkippedMessage(execution) : null,
    locationNote: cookieImportLocationDescription(execution)
  }
}

// Degraded imports still return ok:true; every caller must surface their warning instead of unqualified success (#9355).
// One import is one toast: stacked toasts let a later warning hide the imported count (#59254).
export function emitBrowserCookieImportToast(
  summary: BrowserCookieImportSummary,
  successMessage: string,
  execution: BrowserCookieImportExecution
): void {
  const { warningNote, partitionNote, googleNote, locationNote } = browserCookieImportSummaryNotes(
    summary,
    execution
  )
  // An undecryptable profile that imported nothing must not lead with an "Imported 0 cookies" title.
  const warningIsTitle = warningNote !== null && summary.importedCookies === 0
  // Undecryptable cookies are part of skippedCookies, so the warning note replaces this count.
  const skipped = summary.warning
    ? 0
    : Math.max(
        0,
        summary.skippedCookies -
          (summary.googleCookiesSkipped ?? 0) -
          (summary.partitionSkippedCookies ?? 0)
      )
  const skippedNote =
    skipped > 0
      ? translate(
          'auto.lib.browser.cookie.import.toast.cookiesSkipped',
          '{{value0}} cookies skipped.',
          { value0: skipped, count: skipped, defaultValue_one: '{{value0}} cookie skipped.' }
        )
      : ''
  const title = warningIsTitle ? warningNote : joinSentences([successMessage, skippedNote])
  const notes = [
    locationNote,
    warningIsTitle ? null : warningNote,
    partitionNote,
    googleNote
  ].filter((note): note is string => note !== null)
  // Google cookies are withheld by design, so on their own they leave the import a success.
  const show = summary.warning || partitionNote ? toast.warning : toast.success
  show(title, {
    ...(notes.length > 0
      ? { description: notes.join('\n'), classNames: { description: 'whitespace-pre-line' } }
      : {}),
    // Notes need longer than the default 4 s to read.
    duration: summary.warning || partitionNote || googleNote ? 12000 : undefined
  })
}
