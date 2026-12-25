import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { BrowserPasswordImportResult } from '../../../../../../shared/browser/passwords/browser-passwords-types'

export function toastBrowserPasswordImportResult(result: BrowserPasswordImportResult): void {
  if (!result.ok) {
    if (result.reason !== 'canceled') {
      const description = result.message ? importFailureDetail(result.message) : undefined
      toast.error(
        translate('settings.browser.passwords.importFailed', 'Could not import passwords'),
        description ? { description } : undefined
      )
    }
    return
  }
  const { imported, duplicates, conflicts, invalid, undecryptable } = result.summary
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
    undecryptable > 0
      ? translate(
          'settings.browser.passwords.importUndecryptable',
          '{{count}} protected by the browser; export a CSV from it instead',
          { count: undecryptable }
        )
      : null
  ].filter((part): part is string => part !== null)
  toast.success(
    translate('settings.browser.passwords.imported', 'Imported {{count}} passwords', {
      count: imported,
      defaultValue_one: 'Imported {{count}} password'
    }),
    skipped.length > 0 ? { description: skipped.join(' · ') } : undefined
  )
}

function importFailureDetail(message: string): string {
  switch (message) {
    case 'too-large':
      return translate('settings.browser.passwords.csvTooLarge', 'The file is too large to import.')
    case 'malformed-csv':
      return translate('settings.browser.passwords.csvMalformed', 'The CSV file is not valid.')
    case 'missing-columns':
      return translate(
        'settings.browser.passwords.csvMissingColumns',
        'The CSV file is missing required columns. It needs URL, username and password columns.'
      )
    case 'too-many-rows':
      return translate(
        'settings.browser.passwords.csvTooManyRows',
        'The CSV file has too many rows.'
      )
    case 'Password import is turned off by your team.':
      return translate(
        'settings.browser.passwords.importBlockedByTeam',
        'Password import is turned off by your team.'
      )
    default:
      return message
  }
}
