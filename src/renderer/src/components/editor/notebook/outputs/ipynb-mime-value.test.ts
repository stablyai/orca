import { expect, it } from 'vitest'
import { ipynbMimeValueText, ipynbOutputItemText } from './ipynb-mime-value'

it('joins only string items of a multiline value, so crafted items cannot throw', () => {
  const crafted: unknown = JSON.parse('["a", {"toString": null}, null, 1, "b"]')
  expect(ipynbMimeValueText(crafted)).toBe('ab')
})

it('shows a JSON mime value as JSON, even when it is an array', () => {
  const value: unknown = JSON.parse('[1, {"city": "Seoul"}, "done"]')
  expect(ipynbOutputItemText('application/json', value)).toBe(JSON.stringify(value, null, 2))
  expect(ipynbOutputItemText('application/vnd.foo+json', ['a', 'b'])).toBe('[\n  "a",\n  "b"\n]')
  expect(ipynbOutputItemText('text/plain', ['a\n', 'b'])).toBe('a\nb')
  expect(ipynbOutputItemText('model/gltf+json', ['{"a":\n', '1}'])).toBe('{"a":\n1}')
})

it('pretty-prints JSON unless array indentation would exceed the budget', () => {
  const numbers = Array.from({ length: 2000 }, (_, index) => index)
  expect(ipynbOutputItemText('application/json', numbers)).toBe(JSON.stringify(numbers, null, 2))
  const deep: unknown = JSON.parse(`${'['.repeat(2000)}${']'.repeat(2000)}`)
  expect(ipynbOutputItemText('application/json', deep)).toBe(JSON.stringify(deep))
  const tooDeep: unknown = JSON.parse(`${'['.repeat(100_000)}${']'.repeat(100_000)}`)
  expect(ipynbOutputItemText('application/json', tooDeep)).toBe('')
})

it('shows a string JSON value as its text', () => {
  const script = 'window.x = "a\\nb"\n'
  expect(ipynbOutputItemText('application/vnd.holoviews_load.v0+json', script)).toBe(script)
  expect(ipynbOutputItemText('application/json', '')).toBe('')
})

it('guards ipynbMimeValueText against deeply nested objects without throwing or quadratic blowup', () => {
  const deep: unknown = JSON.parse(`${'{"a":'.repeat(2000)}1${'}'.repeat(2000)}`)
  expect(ipynbMimeValueText(deep)).toBe(JSON.stringify(deep))
  const tooDeep: unknown = JSON.parse(`${'{"a":'.repeat(100_000)}1${'}'.repeat(100_000)}`)
  expect(ipynbMimeValueText(tooDeep)).toBe('')
})
