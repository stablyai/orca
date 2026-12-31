// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { MarkdownDocumentListingCapacityError } from '../../../../../../shared/file-listing/markdown-document-listing-limits'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  markdownDocumentsFromDirectoryEntries,
  resolveContainingDirectoryInsideRoot
} from './markdown-directory-documents'
import { getMarkdownDocumentIndex, resolveMarkdownDocLink } from './markdown-doc-links'
import { useMarkdownDocuments } from './useMarkdownDocuments'

const VAULT_ROOT = '/vault'

const runtimeMocks = vi.hoisted(() => ({
  listRuntimeMarkdownDocuments: vi.fn(),
  readRuntimeDirectory: vi.fn(),
  statRuntimePath: vi.fn()
}))

vi.mock('@/store/index', () => {
  const state = {
    openFile: vi.fn(),
    openMarkdownPreview: vi.fn()
  }
  const useAppStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state
  })
  return { useAppStore }
})
vi.mock('./markdown-document-worktree-path-selector', () => ({
  selectMarkdownDocumentWorktreePath: () => VAULT_ROOT
}))
vi.mock('@/lib/workspace/ownership/connection-owner-resolution', () => ({
  getConnectionIdFromState: () => null
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  getRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))
vi.mock('../../file-ownership/restored-editor-workspace-runtime-owner', () => ({
  findRestoredEditorWorkspaceRuntimeOwner: () => null
}))
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  listRuntimeMarkdownDocuments: runtimeMocks.listRuntimeMarkdownDocuments,
  statRuntimePath: runtimeMocks.statRuntimePath
}))
vi.mock('@/runtime/files/reads/runtime-directory-read', () => ({
  readRuntimeDirectory: runtimeMocks.readRuntimeDirectory
}))

function entry(name: string, isDirectory = false): DirEntry {
  return { name, isDirectory, isSymlink: false }
}

function openMarkdown(relativePath: string): OpenFile {
  const filePath = `${VAULT_ROOT}/${relativePath}`
  return {
    id: filePath,
    filePath,
    relativePath,
    worktreeId: 'wt-vault',
    language: 'markdown',
    isDirty: false,
    mode: 'edit'
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('resolveContainingDirectoryInsideRoot', () => {
  it('resolves POSIX, Windows, drive-root, and WSL UNC directories inside the workspace root', () => {
    expect(resolveContainingDirectoryInsideRoot('/vault', '/vault/docs/guide/index.md')).toEqual({
      dirPath: '/vault/docs/guide',
      dirRelativePath: 'docs/guide',
      dirKey: '/vault/docs/guide'
    })
    expect(resolveContainingDirectoryInsideRoot('/vault', '/vault/README.md')).toEqual({
      dirPath: '/vault',
      dirRelativePath: '',
      dirKey: '/vault'
    })
    expect(resolveContainingDirectoryInsideRoot('C:\\vault', 'C:\\vault\\notes\\index.md')).toEqual(
      {
        dirPath: 'C:\\vault\\notes',
        dirRelativePath: 'notes',
        dirKey: 'c:/vault/notes'
      }
    )
    expect(resolveContainingDirectoryInsideRoot('C:\\', 'C:\\index.md')).toEqual({
      dirPath: 'C:\\',
      dirRelativePath: '',
      dirKey: 'c:/'
    })
    expect(
      resolveContainingDirectoryInsideRoot(
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\vault',
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\vault\\notes\\index.md'
      )
    ).toEqual({
      dirPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\vault\\notes',
      dirRelativePath: 'notes',
      dirKey: '//wsl/ubuntu/home/dev/vault/notes'
    })
  })

  it('rejects files outside the workspace root or traversing with parent segments', () => {
    expect(resolveContainingDirectoryInsideRoot('/vault', '/outside/note.md')).toBeNull()
    expect(resolveContainingDirectoryInsideRoot('/vault', '/vault/../outside/note.md')).toBeNull()
    expect(resolveContainingDirectoryInsideRoot('/vault', '/vault')).toBeNull()
  })
})

describe('markdownDocumentsFromDirectoryEntries', () => {
  it('keeps only safe Markdown files, builds workspace-relative paths, and honors the listing budget', () => {
    const documents = markdownDocumentsFromDirectoryEntries(
      [
        entry('notes', true),
        entry('image.png'),
        entry('../escape.md'),
        entry('nested/path.md'),
        entry('02-second.mdx'),
        entry('01-first.md'),
        entry('03-third.markdown')
      ],
      '/vault/docs/guide',
      'docs/guide',
      { maxDocuments: 2 }
    )

    expect(documents).toEqual([
      {
        filePath: '/vault/docs/guide/01-first.md',
        relativePath: 'docs/guide/01-first.md',
        basename: '01-first.md',
        name: '01-first'
      },
      {
        filePath: '/vault/docs/guide/02-second.mdx',
        relativePath: 'docs/guide/02-second.mdx',
        basename: '02-second.mdx',
        name: '02-second'
      }
    ])
  })

  it('preserves Windows separators in filePath while keeping forward slashes in relativePath', () => {
    const documents = markdownDocumentsFromDirectoryEntries(
      [entry('sub\\bad.md'), entry('01-intro.md')],
      'C:\\vault\\guide',
      'guide'
    )

    expect(documents).toEqual([
      {
        filePath: 'C:\\vault\\guide\\01-intro.md',
        relativePath: 'guide/01-intro.md',
        basename: '01-intro.md',
        name: '01-intro'
      }
    ])
  })
})

describe('useMarkdownDocuments capacity overflow fallback', () => {
  it('resolves sibling wikilinks in the active folder and switches folders cleanly after capacity overflow', async () => {
    runtimeMocks.listRuntimeMarkdownDocuments.mockRejectedValue(
      new MarkdownDocumentListingCapacityError()
    )
    runtimeMocks.readRuntimeDirectory.mockImplementation(async (_ctx, dirPath: string) => {
      if (dirPath === '/vault/docs/guide') {
        return [entry('00-index.md'), entry('01-intro.md'), entry('diagram.png')]
      }
      if (dirPath === '/vault/docs/api') {
        return [entry('overview.md'), entry('auth.md')]
      }
      return []
    })

    const { result, rerender } = renderHook(
      ({ file }) => useMarkdownDocuments(file, true, 'rich', async () => true),
      { initialProps: { file: openMarkdown('docs/guide/00-index.md') } }
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const guideIndex = getMarkdownDocumentIndex(result.current.markdownDocuments)
    expect(resolveMarkdownDocLink('01-intro', guideIndex)).toEqual({
      status: 'resolved',
      document: {
        filePath: '/vault/docs/guide/01-intro.md',
        relativePath: 'docs/guide/01-intro.md',
        basename: '01-intro.md',
        name: '01-intro'
      },
      heading: null
    })
    expect(resolveMarkdownDocLink('docs/guide/01-intro', guideIndex)).toEqual({
      status: 'resolved',
      document: {
        filePath: '/vault/docs/guide/01-intro.md',
        relativePath: 'docs/guide/01-intro.md',
        basename: '01-intro.md',
        name: '01-intro'
      },
      heading: null
    })

    rerender({ file: openMarkdown('docs/api/overview.md') })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const apiIndex = getMarkdownDocumentIndex(result.current.markdownDocuments)
    expect(resolveMarkdownDocLink('auth', apiIndex)).toEqual({
      status: 'resolved',
      document: {
        filePath: '/vault/docs/api/auth.md',
        relativePath: 'docs/api/auth.md',
        basename: 'auth.md',
        name: 'auth'
      },
      heading: null
    })
    expect(resolveMarkdownDocLink('01-intro', apiIndex)).toEqual({ status: 'missing' })
  })
})
