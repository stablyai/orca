import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

/** The Passwords group's two switches, in the order they are drawn: offer to save, then Touch ID. */
export function getBrowserPasswordPreferencesSearchEntries(
  t: Translate = translate
): [SettingsSearchEntry, SettingsSearchEntry] {
  const keywords = (...extra: string[][]): string[] => [
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.2d2d995c58',
      'browser',
      undefined,
      t
    ),
    ...translateSearchKeyword(
      'settings.browser.passwords.searchKeywords.passwords',
      'passwords',
      undefined,
      t
    ),
    ...extra.flat()
  ]
  return [
    {
      title: t('settings.browser.passwords.offerToSave', 'Offer to save passwords'),
      description: t(
        'settings.browser.passwords.offerToSaveDescription',
        'After you sign in to a site in Orca’s browser, offer to save the login.'
      ),
      keywords: keywords(
        translateSearchKeyword(
          'settings.browser.passwords.searchKeywords.logins',
          'logins',
          undefined,
          t
        )
      )
    },
    {
      title: t('settings.browser.passwords.fillReauth', 'Ask for Touch ID before filling'),
      description: t(
        'settings.browser.passwords.fillReauthDescription',
        'For a shared computer. Showing or copying a password already asks.'
      ),
      keywords: keywords(
        translateSearchKeyword(
          'settings.browser.passwords.searchKeywords.autofill',
          'autofill',
          undefined,
          t
        ),
        translateSearchKeyword(
          'settings.browser.passwords.searchKeywords.touchId',
          'touch id',
          undefined,
          t
        )
      )
    }
  ]
}
