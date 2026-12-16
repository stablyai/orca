import { afterEach, expect, it, vi } from 'vitest'

const { toastError, statUserOpenedPath } = vi.hoisted(() => ({
  toastError: vi.fn(),
  statUserOpenedPath: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath }))
vi.mock('@/lib/workspace/ownership/connection-owner-resolution', () => ({
  getConnectionIdFromState: () => null
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  getRuntimeTargetForWorktreeOwner: () => ({ kind: 'local' })
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ getKnownWorktreeById: () => ({ path: '/repo' }) }) }
}))
vi.mock('../workspace-doc/doc-preview-document-actions', () => ({
  openDocPreviewSource: vi.fn()
}))

import { openBrowserFileSource } from './browser-file-editor-open'

it('shows the browser file open failure without the Electron IPC wrapper', async () => {
  statUserOpenedPath.mockRejectedValueOnce(
    new Error("Error invoking remote method 'fs:stat': Error: EACCES: permission denied")
  )

  await openBrowserFileSource('wt-1', '/repo/a.txt')

  expect(toastError).toHaveBeenCalledWith('EACCES: permission denied')
})

afterEach(() => {
  vi.clearAllMocks()
})
