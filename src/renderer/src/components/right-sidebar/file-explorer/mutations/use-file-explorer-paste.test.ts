// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '@/store'
import { clearFileExplorerUndoHistory } from '@/lib/files/explorer/fileExplorerUndoRedo'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import type { ImportItemResult } from '#shared/file-import/filesystem-import-result'
import { useFileExplorerPaste } from './use-file-explorer-paste'

type PasteSetup = {
  readClipboardPasteContent?: ReturnType<typeof vi.fn>
  importExternalPaths?: ReturnType<typeof vi.fn>
  refreshDir?: ReturnType<typeof vi.fn>
  setSelectedPath?: ReturnType<typeof vi.fn>
  operationOwner?: FileExplorerOperationOwner
  displayRootPath?: string
}

function renderPaste({
  readClipboardPasteContent = vi.fn(async () => ({
    text: '',
    filePaths: ['/src/a.txt'],
    linkHtml: '',
    hasImage: null
  })),
  importExternalPaths = vi.fn(async () => ({
    results: [{ sourcePath: '/src/a.txt', status: 'imported', destPath: '/repo/dest/a.txt', kind: 'file', renamed: false }]
  })),
  refreshDir = vi.fn(async () => {}),
  setSelectedPath = vi.fn(),
  operationOwner = { kind: 'local' },
  displayRootPath = '/repo'
}: PasteSetup = {}) {
  vi.stubGlobal('api', {
    ui: { readClipboardPasteContent },
    fs: { importExternalPaths }
  })
  const { result, rerender } = renderHook(
    ({ owner, root }) =>
      useFileExplorerPaste({
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        worktreePath: '/repo',
        displayRootPath: root,
        refreshDir: refreshDir as (dirPath: string) => Promise<void>,
        setSelectedPath: setSelectedPath as (path: string | null) => void,
        operationOwner: owner
      }),
    { initialProps: { owner: operationOwner, root: displayRootPath } }
  )
  return { paste: result.current, rerender, readClipboardPasteContent, importExternalPaths, refreshDir, setSelectedPath }
}

afterEach(() => {
  clearFileExplorerUndoHistory()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('imports clipboard files into the target folder and selects the first paste', async () => {
  const { paste, importExternalPaths, refreshDir, setSelectedPath } = renderPaste()

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(importExternalPaths).toHaveBeenCalledTimes(1)
  expect(importExternalPaths.mock.calls[0][0]).toMatchObject({
    sourcePaths: ['/src/a.txt'],
    destDir: '/repo/dest'
  })
  expect(refreshDir).toHaveBeenCalledWith('/repo/dest')
  expect(setSelectedPath).toHaveBeenCalledWith('/repo/dest/a.txt')
})

it('selects the deconflicted destination name when the folder already has that file', async () => {
  const results: ImportItemResult[] = [
    {
      sourcePath: '/src/a.txt',
      status: 'imported',
      destPath: '/repo/dest/a copy.txt',
      kind: 'file',
      renamed: true
    }
  ]
  const { paste, setSelectedPath } = renderPaste({
    importExternalPaths: vi.fn(async () => ({ results }))
  })

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(setSelectedPath).toHaveBeenCalledWith('/repo/dest/a copy.txt')
})

it('reports when the clipboard holds no copied files and imports nothing', async () => {
  const info = vi.spyOn(toast, 'info').mockImplementation(() => '')
  const { paste, importExternalPaths, refreshDir } = renderPaste({
    readClipboardPasteContent: vi.fn(async () => ({
      text: 'plain text',
      filePaths: [],
      linkHtml: '',
      hasImage: null
    }))
  })

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(importExternalPaths).not.toHaveBeenCalled()
  expect(refreshDir).not.toHaveBeenCalled()
  expect(info).toHaveBeenCalledWith('No copied files to paste.')
})

it('ignores a destination outside the displayed root', async () => {
  const { paste, readClipboardPasteContent, importExternalPaths } = renderPaste()

  await act(async () => {
    await paste('/elsewhere')
  })

  expect(readClipboardPasteContent).not.toHaveBeenCalled()
  expect(importExternalPaths).not.toHaveBeenCalled()
})

it('does nothing for a read-only runtime owner', async () => {
  const { paste, readClipboardPasteContent } = renderPaste({
    operationOwner: {
      kind: 'runtime',
      environmentId: 'env',
      executionHostId: 'runtime:env',
      readOnly: true
    }
  })

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(readClipboardPasteContent).not.toHaveBeenCalled()
})

it('toasts the import failure without refreshing', async () => {
  const error = vi.spyOn(toast, 'error').mockImplementation(() => '')
  const { paste, refreshDir, setSelectedPath } = renderPaste({
    importExternalPaths: vi.fn(async () => {
      throw new Error('ENOSPC: no space left on device')
    })
  })

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(refreshDir).not.toHaveBeenCalled()
  expect(setSelectedPath).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})

it('reports skipped items and keeps the selection when nothing imported', async () => {
  const error = vi.spyOn(toast, 'error').mockImplementation(() => '')
  const results: ImportItemResult[] = [
    { sourcePath: '/src/link', status: 'skipped', reason: 'symlink' }
  ]
  const { paste, refreshDir, setSelectedPath } = renderPaste({
    readClipboardPasteContent: vi.fn(async () => ({
      text: '',
      filePaths: ['/src/link'],
      linkHtml: '',
      hasImage: null
    })),
    importExternalPaths: vi.fn(async () => ({ results }))
  })

  await act(async () => {
    await paste('/repo/dest')
  })

  expect(refreshDir).toHaveBeenCalledWith('/repo/dest')
  expect(setSelectedPath).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})

it('does not select into a workspace or root left while the clipboard read was pending', async () => {
  const pending = Promise.withResolvers<{
    text: string
    filePaths: string[]
    linkHtml: string
    hasImage: null
  }>()
  const { paste, rerender, setSelectedPath } = renderPaste({
    readClipboardPasteContent: vi.fn(() => pending.promise)
  })

  const pasting = paste('/repo/dest')
  rerender({ owner: { kind: 'local' }, root: '/repo/other' })
  pending.resolve({ text: '', filePaths: ['/src/a.txt'], linkHtml: '', hasImage: null })
  await act(async () => {
    await pasting
  })

  expect(setSelectedPath).not.toHaveBeenCalled()
})
