import { expect, it } from 'vitest'
import { parseBrowserExtensionJson } from './browser-extension-json'

// Chromium 159 loads or refuses an unpacked extension with each of these in manifest.json.
it.each([
  ['{// c\n"a":1}', { a: 1 }],
  ['{/* a\nb */"a":1} // end', { a: 1 }],
  ['\ufeff// c\n{"a":1}', { a: 1 }],
  [String.raw`{"a":"\" // b /* c */ d"} /***/`, { a: '" // b /* c */ d' }]
])('reads %j like Chrome', (text, expected) => {
  expect(parseBrowserExtensionJson(text)).toEqual(expected)
})

it.each([
  '{"a":1,}',
  '{"a":1, // c\n}',
  '{# c\n"a":1}',
  '{"a":1} /* c',
  '{"a":1 /* c }',
  '{"a":tr/**/ue}'
])('refuses %j like Chrome', (text) => {
  expect(() => parseBrowserExtensionJson(text)).toThrow()
})
