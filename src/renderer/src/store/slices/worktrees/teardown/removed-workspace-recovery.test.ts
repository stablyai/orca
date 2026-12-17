// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LazyChunkLoadError, loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { makeOpenFile } from '../../editor/types/open-file.test-fixture'
import { noticeRemovedUnsavedFiles } from './removed-workspace-unsaved-files'

it('withdraws an unrelated reload when a removal leaves edits outside its checkpoint', async () => {
  const file = makeOpenFile({ id: 'draft', worktreeId: 'removed', isDirty: true })
  const state = {
    ...useAppStore.getState(),
    openFiles: [file],
    editorDrafts: { draft: 'only copy' }
  }
  const failImport = () =>
    loadChunkWithRetry(
      () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
      { retries: 0 }
    )
  let unloaded = false
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    unloaded = true
    throw new Error('document unloaded')
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    window.addEventListener(
      'beforeunload',
      () => noticeRemovedUnsavedFiles(state, new Set([file.id])),
      { once: true }
    )
    await expect(failImport()).rejects.toBeInstanceOf(LazyChunkLoadError)
    await vi.dynamicImportSettled()
    await expect(failImport()).rejects.toBeInstanceOf(LazyChunkLoadError)
    expect(unloaded).toBe(false)

    const notice = toast.getToasts().find((entry) => 'onDismiss' in entry && entry.onDismiss)
    if (!notice || !('onDismiss' in notice)) {
      throw new Error('No recovery notice')
    }
    notice.onDismiss?.(notice)
    toast.dismiss(notice.id)
    await expect(failImport()).rejects.toBeInstanceOf(LazyChunkLoadError)
    expect(unloaded).toBe(true)
  } finally {
    vi.restoreAllMocks()
  }
})
