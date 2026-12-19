import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'

export function browserImportSuccessMessage(
  count: number,
  browserLabel: string,
  browserProfile: string | undefined,
  t: Translate = translate
): string {
  if (browserProfile) {
    return count === 1
      ? t(
          'browser.import.browserProfileImportedOne',
          'Imported 1 cookie from {{browser}} ({{profile}}).',
          { browser: browserLabel, profile: browserProfile }
        )
      : t(
          'auto.components.browser.pane.BrowserToolbarMenu.c5f0e4d3b2a1',
          'Imported {{value0}} cookies from {{value1}} ({{value2}}).',
          { value0: count, value1: browserLabel, value2: browserProfile }
        )
  }
  return count === 1
    ? t('browser.import.browserImportedOne', 'Imported 1 cookie from {{browser}}.', {
        browser: browserLabel
      })
    : t(
        'auto.components.browser.pane.BrowserToolbarMenu.d6a1f5e4c3b2',
        'Imported {{value0}} cookies from {{value1}}.',
        { value0: count, value1: browserLabel }
      )
}

export function browserFileImportSuccessMessage(count: number, t: Translate = translate): string {
  return count === 1
    ? t('browser.import.fileImportedOne', 'Imported 1 cookie from file.')
    : t(
        'auto.components.browser.pane.BrowserToolbarMenu.53bbe3dab4',
        'Imported {{value0}} cookies from file.',
        { value0: count }
      )
}
