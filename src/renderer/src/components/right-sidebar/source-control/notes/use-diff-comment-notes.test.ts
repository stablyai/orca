// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { SupersededClipboardWriteError } from '../../../../../../shared/clipboard/clipboard-text'
import { useSourceControlDiffCommentNotes } from './use-diff-comment-notes'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), message: vi.fn(), success: vi.fn() } }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, value: string) => value
}))
vi.mock('../../../diff-comments/use-visible-worktree-diff-comments', () => ({
  useVisibleWorktreeDiffComments: () => ({ comments: [{ id: 'c1', filePath: 'src/a.ts' }] })
}))
vi.mock('../../../diff-comments/use-diff-comment-owner', () => ({ useOwnedDiffComments: () => [] }))
vi.mock('@/runtime/hosts/platform/worktree-host-folds-unicode-spellings', () => ({
  lazyWorktreeHostFoldsUnicodeSpellings: () => () => false
}))
vi.mock('../../../../../../shared/file-review/diff-comments-format', () => ({
  formatDiffComments: () => 'notes'
}))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function stubClipboardWrite(write: (text: string) => Promise<void>): void {
  vi.stubGlobal('api', { ui: { writeClipboardText: write } })
}

function renderNotesHook() {
  return renderHook(() =>
    useSourceControlDiffCommentNotes({
      activeWorktreeId: 'wt-1',
      deleteDiffCommentsByIds: vi.fn(async () => true)
    })
  )
}

it('shows no failure toast when a newer copy takes the clipboard first', async () => {
  stubClipboardWrite(() =>
    Promise.reject(new SupersededClipboardWriteError('Clipboard write superseded'))
  )
  const { result } = renderNotesHook()
  await act(() => result.current.handleCopyDiffComments())
  expect(toast.error).not.toHaveBeenCalled()
})

it('reports a write that actually fails', async () => {
  stubClipboardWrite(() => Promise.reject(new Error('Clipboard write denied')))
  const { result } = renderNotesHook()
  await act(() => result.current.handleCopyDiffComments())
  expect(toast.error).toHaveBeenCalledTimes(1)
})
