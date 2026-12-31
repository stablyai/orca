import type { BrowserPasswordImportSummary } from '#shared/browser/passwords/browser-passwords-types'
import { translate } from '@/i18n/i18n'

export function describeSkippedBrowserPasswords(
  { duplicates, conflicts, invalid, undecryptable }: BrowserPasswordImportSummary,
  includeProtected = true
): string | undefined {
  const skipped = [
    duplicates > 0
      ? translate('settings.browser.passwords.importDuplicates', '{{count}} already saved', {
          count: duplicates
        })
      : null,
    conflicts > 0
      ? translate(
          'settings.browser.passwords.importConflicts',
          '{{count}} kept because a different password is saved',
          { count: conflicts }
        )
      : null,
    invalid > 0
      ? translate('settings.browser.passwords.importInvalid', '{{count}} unreadable rows', {
          count: invalid,
          defaultValue_one: '{{count}} unreadable row'
        })
      : null,
    includeProtected && undecryptable > 0
      ? translate(
          'settings.browser.passwords.importUndecryptable',
          '{{count}} protected by the browser; export a CSV from it instead',
          { count: undecryptable }
        )
      : null
  ].filter((part): part is string => part !== null)
  return skipped.length > 0 ? skipped.join(' · ') : undefined
}
