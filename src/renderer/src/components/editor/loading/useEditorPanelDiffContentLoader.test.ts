// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getRuntimeGitDiff } from '@/runtime/source-control/git/runtime-git-diff-client'
import { useAppStore } from '@/store/index'
import type { DiffContent } from './editor-panel-content-types'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'local' } })
}))
vi.mock('@/runtime/source-control/git/runtime-git-diff-client', () => ({
  getRuntimeGitDiff: vi.fn()
}))
afterEach(cleanup)

it('preserves the editable disk baseline across a failed switch from the read-only preview', async () => {
  const file: OpenFile = {
    id: 'diff',
    worktreeId: 'wt',
    filePath: '/repo/file.txt',
    relativePath: 'file.txt',
    mode: 'diff',
    diffSource: 'unstaged',
    language: 'plaintext',
    isDirty: false
  }
  useAppStore.setState({ openFiles: [file], editorDrafts: {} })
  const baseline = () => useAppStore.getState().openFiles[0]?.lastKnownDiskSignature
  const text = {
    kind: 'text',
    originalContent: '',
    modifiedContent: '中文',
    originalIsBinary: false,
    modifiedIsBinary: false
  } as const
  vi.mocked(getRuntimeGitDiff)
    .mockResolvedValueOnce({ ...text, encoding: 'gb18030' })
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockResolvedValueOnce({
      ...text,
      modifiedContent: 'restored',
      modifiedUtf8DiskSignature: 'original-byte-signature'
    })

  const { result } = renderHook(() => {
    const [contents, setDiffContents] = useState<Record<string, DiffContent>>({})
    const load = useEditorPanelDiffContentLoader({
      diffReadGenerationCounterRef: useRef(0),
      diffReadGenerationRef: useRef({}),
      outstandingDiffReadsRef: useRef({}),
      setDiffContents
    })
    return { contents, load }
  })
  await act(() => result.current.load({ ...file, diffEncoding: 'gb18030' }))
  expect(result.current.contents.diff.modifiedContent).toBe('中文')
  await act(() => result.current.load(file))
  expect(result.current.contents.diff.loadError).toContain('connection lost')
  expect(result.current.contents.diff.modifiedContent).toBe('')
  expect(baseline()).toBeUndefined()

  await act(() => result.current.load(file, { force: true, wakeWslDistro: true }))
  expect(result.current.contents.diff).toMatchObject({ modifiedContent: 'restored' })
  expect(result.current.contents.diff.loadError).toBeUndefined()
  expect(baseline()).toBe('original-byte-signature')

  useAppStore.getState().setEditorDraft(file.id, 'my unsaved edit')
  vi.mocked(getRuntimeGitDiff).mockRejectedValueOnce(new Error('background read failed'))
  await act(() => result.current.load(file))
  expect(result.current.contents.diff.modifiedContent).toBe('restored')
  expect(result.current.contents.diff.loadError).toBeUndefined()
  expect(useAppStore.getState().editorDrafts[file.id]).toBe('my unsaved edit')
  expect(baseline()).toBe('original-byte-signature')
})
