import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import {
  FILE_READ_DIR_MAX_PAGE_ENTRIES,
  type DirEntryPage
} from '../../../../../../shared/file-listing/file-dir-page'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { readContainingDirectoryMarkdownDocuments } from './markdown-directory-documents'

const pageMocks = vi.hoisted(() => ({
  readRuntimeDirectoryPage: vi.fn()
}))

vi.mock('@/runtime/files/reads/runtime-directory-page-client', () => ({
  readRuntimeDirectoryPage: pageMocks.readRuntimeDirectoryPage
}))

const context: RuntimeFileOperationArgs = {
  target: { kind: 'local' },
  worktreeId: 'wt-vault',
  worktreePath: '/vault'
}

function entry(name: string, isDirectory = false): DirEntry {
  return { name, isDirectory, isSymlink: false }
}

function page(entries: DirEntry[], hasMore: boolean, total = entries.length): DirEntryPage {
  return { entries, total, hasMore }
}

describe('readContainingDirectoryMarkdownDocuments', () => {
  beforeEach(() => {
    pageMocks.readRuntimeDirectoryPage.mockReset()
  })

  it('reads later pages after the previous page cursor and sorts the Markdown files', async () => {
    pageMocks.readRuntimeDirectoryPage.mockImplementation(
      async (_context, dirPath: string, request: { after?: { name: string }; limit: number }) => {
        expect(dirPath).toBe('/vault/docs')
        expect(request.limit).toBe(FILE_READ_DIR_MAX_PAGE_ENTRIES)
        if (!request.after) {
          return page([entry('b.md'), entry('assets', true)], true, 3)
        }
        expect(request.after).toEqual({ name: 'assets', isDirectory: true })
        return page([entry('a.md')], false, 3)
      }
    )

    await expect(
      readContainingDirectoryMarkdownDocuments(context, '/vault/docs', 'docs')
    ).resolves.toEqual([
      {
        filePath: '/vault/docs/a.md',
        relativePath: 'docs/a.md',
        basename: 'a.md',
        name: 'a'
      },
      {
        filePath: '/vault/docs/b.md',
        relativePath: 'docs/b.md',
        basename: 'b.md',
        name: 'b'
      }
    ])
    expect(pageMocks.readRuntimeDirectoryPage).toHaveBeenCalledTimes(2)
  })

  it('stops when the Markdown budget is exhausted and does not request the next page', async () => {
    pageMocks.readRuntimeDirectoryPage.mockResolvedValue(
      page([entry('b.md'), entry('a.md'), entry('c.md')], true, 20_001)
    )

    const documents = await readContainingDirectoryMarkdownDocuments(
      context,
      '/vault/docs',
      'docs',
      { maxDocuments: 1 }
    )

    expect(documents.map((document) => document.basename)).toEqual(['b.md'])
    expect(pageMocks.readRuntimeDirectoryPage).toHaveBeenCalledTimes(1)
  })

  it('stops when a later page repeats the same cursor', async () => {
    pageMocks.readRuntimeDirectoryPage.mockResolvedValue(page([entry('keep.png')], true, 9_000))

    await expect(
      readContainingDirectoryMarkdownDocuments(context, '/vault/docs', 'docs')
    ).resolves.toEqual([])
    expect(pageMocks.readRuntimeDirectoryPage).toHaveBeenCalledTimes(2)
  })
})
