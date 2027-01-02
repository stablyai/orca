import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { renderKimiBalanceTemplate } from './usage-format-template'

it('omits empty quota groups but retains the Kimi API balance and template spacing', () => {
  const template = '[{5h} {5h.reset} ][{7d.resetAt} ][{30d} ][{fable} ]{provider}  {balance}'
  expect(renderKimiBalanceTemplate(template, '¥1.23', translate, 'en-US')).toBe('Kimi API  ¥1.23')
  expect(renderKimiBalanceTemplate('[{5h} {balance}]', '< ¥0.01', translate, 'en-US')).toBe(
    '< ¥0.01'
  )
})
