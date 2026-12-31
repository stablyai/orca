import { beforeEach, expect, it, vi } from 'vitest'
import type * as MarkdownDocumentTemplatesModule from '../markdown/documents/markdown-document-templates'
import {
  createUntitledMarkdownFile,
  createUntitledMarkdownFileWithTemplateSelection,
  isGeneratedUntitledMarkdownPath
} from './create-untitled-markdown'

const taken = vi.hoisted(() => new Set<string>())
const listTemplates = vi.hoisted(() => vi.fn(async () => []))
const requestSelection = vi.hoisted(() => vi.fn(async () => ({ type: 'blank' as const })))
vi.mock('../../../runtime/files/metadata/runtime-file-metadata-client', () => ({
  runtimePathExists: async (_context: unknown, path: string) => taken.has(path)
}))
vi.mock('../../../runtime/files/mutations/runtime-file-mutation-client', () => ({
  createRuntimePath: async () => {},
  deleteRuntimePath: async () => {},
  writeRuntimeFile: async () => ({ ok: true })
}))
vi.mock('../markdown/documents/markdown-document-templates', async (importOriginal) => {
  const actual = await importOriginal<typeof MarkdownDocumentTemplatesModule>()
  return {
    ...actual,
    listMarkdownDocumentTemplates: listTemplates
  }
})
vi.mock('../markdown/documents/markdown-template-picker-request', () => ({
  requestMarkdownTemplateSelection: requestSelection
}))

beforeEach(() => {
  taken.clear()
  listTemplates.mockClear()
  requestSelection.mockClear()
})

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

it.each([
  ['/w/untitled.md', true],
  ['/w/untitled-2.md', true],
  ['C:\\repo\\UNTITLED-12.MD', true],
  ['/w/README.md', false],
  ['/w/untitled (recovered).md', false],
  ['/w/untitled.txt', false]
])('matches generated untitled markdown path %s -> %s', (filePath, expected) => {
  expect(isGeneratedUntitledMarkdownPath(filePath)).toBe(expected)
})

it('creates a blank untitled markdown directly without template discovery while template selection preserves picker flow', async () => {
  const createdDirect = await createUntitledMarkdownFile('/w', 'repo::/w', undefined, {
    kind: 'local'
  })
  expect(createdDirect?.relativePath).toBe('untitled.md')
  expect(createdDirect?.deleteUntouchedOnClose).toBeUndefined()
  expect(createdDirect?.newlyCreatedUntitled).toBe(true)
  expect(listTemplates).not.toHaveBeenCalled()
  expect(requestSelection).not.toHaveBeenCalled()

  const createdRecovered = await createUntitledMarkdownFile(
    '/w',
    'repo::/w',
    undefined,
    { kind: 'local' },
    { recoveredDocument: { originalPath: '/gone/a.md', content: 'draft' } }
  )
  expect(createdRecovered.newlyCreatedUntitled).toBeUndefined()

  const createdSource = await createUntitledMarkdownFileWithTemplateSelection(
    '/w',
    'repo::/w',
    undefined,
    { kind: 'local' }
  )
  expect(createdSource?.relativePath).toBe('untitled.md')
  expect(createdSource?.newlyCreatedUntitled).toBe(true)
  expect(listTemplates).toHaveBeenCalledTimes(1)
  expect(requestSelection).toHaveBeenCalledTimes(1)
})
