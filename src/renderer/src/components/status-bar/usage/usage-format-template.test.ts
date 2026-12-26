import { expect, it } from 'vitest'
import { renderUsageFormatTemplate } from './usage-format-template'

const values = { '5h': '45%', '7d': '', '30d': '20%' }

it('keeps a saved template with a group in literal brackets', () => {
  expect(renderUsageFormatTemplate('[[{5h}]] [[{7d}]]', values)).toBe('[45%] []')
})

it('shows a separator only between a shown group and the next shown group', () => {
  expect(renderUsageFormatTemplate('[{5h}][[ · ]][{7d}][[ | ]][{30d}][[ · ]]', values)).toBe(
    '45% | 20%'
  )
})
