import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getBrowserPasswordsTitle(t: Translate = translate): string {
  return t('settings.browser.passwords.title', 'Passwords')
}

export function getBrowserPasswordsDescription(t: Translate = translate): string {
  return t(
    'settings.browser.passwords.description',
    'Saved logins for Orca’s browser: add, import, edit and delete them.'
  )
}

export function getBrowserPasswordsSearchEntry(t?: Translate): SettingsSearchEntry {
  return {
    title: getBrowserPasswordsTitle(t),
    description: getBrowserPasswordsDescription(t),
    keywords: searchKeywords(
      [
        ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
        ['settings.browser.passwords.searchKeywords.passwords', 'passwords'],
        ['settings.browser.passwords.searchKeywords.logins', 'logins'],
        ['settings.browser.passwords.searchKeywords.autofill', 'autofill'],
        ['settings.browser.passwords.searchKeywords.import', 'import'],
        ['settings.browser.passwords.searchKeywords.csv', 'csv'],
        ['settings.browser.passwords.searchKeywords.vault', 'vault'],
        ['settings.browser.passwords.offerToSave', 'Offer to save passwords'],
        ['settings.browser.passwords.fillReauth', 'Ask for Touch ID before filling'],
        ['settings.browser.passwords.searchKeywords.touchId', 'touch id']
      ],
      t
    )
  }
}

export function browserPasswordHostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}
