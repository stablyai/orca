import { expect, it } from 'vitest'
import { ipynbMimeValueText } from './ipynb-mime-value'

it('joins only string items of a multiline value, so crafted items cannot throw', () => {
  const crafted: unknown = JSON.parse('["a", {"toString": null}, null, 1, "b"]')
  expect(ipynbMimeValueText(crafted)).toBe('ab')
})
