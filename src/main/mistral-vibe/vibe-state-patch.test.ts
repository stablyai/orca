import { expect, it } from 'vitest'
import { applyVibePatch } from './vibe-state-patch'

it('applies streamed patches without mutating the prior snapshot or escaping its objects', () => {
  const original = { content: [{ text: 'Hello' }], 'a/b': { '~key': [1] } }
  expect(
    applyVibePatch(original, [
      { op: 'append', path: '/content/0/text', value: ' world' },
      { op: 'add', path: '/a~1b/~0key/-', value: 2 }
    ])
  ).toEqual({ content: [{ text: 'Hello world' }], 'a/b': { '~key': [1, 2] } })
  expect(original).toEqual({ content: [{ text: 'Hello' }], 'a/b': { '~key': [1] } })
  for (const path of ['/__proto__/polluted', '/constructor/prototype/polluted']) {
    expect(() => applyVibePatch(original, [{ op: 'replace', path, value: true }])).toThrow(
      'Unsafe Vibe patch path'
    )
  }
  for (const path of ['/content/01/text', '/content/1', '/missing']) {
    expect(() => applyVibePatch(original, [{ op: 'replace', path, value: true }])).toThrow()
  }
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
})
