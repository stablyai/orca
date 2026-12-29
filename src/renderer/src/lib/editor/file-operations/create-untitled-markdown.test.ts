import { beforeEach, expect, it, vi } from 'vitest'
import { createUntitledMarkdownFile } from './create-untitled-markdown'

const taken = vi.hoisted(() => new Set<string>())
vi.mock('../../../runtime/files/metadata/runtime-file-metadata-client', () => ({
  runtimePathExists: async (_context: unknown, path: string) => taken.has(path)
}))
vi.mock('../../../runtime/files/mutations/runtime-file-mutation-client', () => ({
  createRuntimePath: async () => {},
  discardRuntimePath: async () => {},
  writeRuntimeFile: async () => ({ ok: true })
}))

beforeEach(() => taken.clear())

const recoveredName = async (name: string, from: string): Promise<string> =>
  (
    await createUntitledMarkdownFile(
      '/w',
      'repo::/w',
      undefined,
      { kind: 'local' },
      {
        recoveredDocument: { originalPath: `/gone/${name}`, content: 'text', from }
      }
    )
  ).relativePath

it.each([
  ['short', 'a.txt', 'docs', 'a (recovered from docs).txt'],
  [
    'with a shorter origin',
    `${'x'.repeat(226)}.txt`,
    'feature-login',
    `${'x'.repeat(226)} (recovered from fea).txt`
  ],
  ['without an origin', `${'x'.repeat(230)}.txt`, 'feature', `${'x'.repeat(230)} (recovered).txt`],
  [
    'with a shorter origin in bytes',
    `${'\u6587'.repeat(74)}.txt`,
    '\u6863'.repeat(60),
    `${'\u6587'.repeat(74)} (recovered from \u6863\u6863).txt`
  ],
  ['with a shorter stem', `${'x'.repeat(250)}.txt`, 'docs', `${'x'.repeat(235)} (recovered).txt`]
])('names a recovered file %s', async (_, name, from, expected) => {
  expect(await recoveredName(name, from)).toBe(expected)
})

it('keeps the name within 255 bytes on every try', async () => {
  const stem = 'x'.repeat(226)
  taken.add(`/w/${stem} (recovered from fea).txt`)
  for (let attempt = 2; attempt < 100; attempt += 1) {
    taken.add(`/w/${stem} (recovered from fea ${attempt}).txt`)
  }
  const name = await recoveredName(`${stem}.txt`, 'feature-login')
  expect(name).toBe(`${stem} (recovered from fea 100).txt`)
  expect(new TextEncoder().encode(name)).toHaveLength(255)
})
