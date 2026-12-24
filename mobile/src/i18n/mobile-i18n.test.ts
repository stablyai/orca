import { expect, it } from 'vitest'
import { activateMobileUiLocale, getMobileUiLocale, translate } from './mobile-i18n'

it("picks a missing key's English default by the English plural rule in another language", async () => {
  await activateMobileUiLocale('ru')
  expect(getMobileUiLocale()).toBe('ru')
  const lines = (count: number): string =>
    translate('test.missingPlural', '{{count}} lines', {
      count,
      defaultValue_one: '{{count}} line'
    })
  expect(lines(1)).toBe('1 line')
  // 21 is "one" in Russian.
  expect(lines(21)).toBe('21 lines')
})
