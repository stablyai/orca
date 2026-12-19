// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useFolderGitMarkerPresent } from './folder-git-marker'

vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'local' } })
}))

const reads = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/store/folder-workspaces/folder-workspace-path-status-read', () => ({
  readFolderWorkspacePathStatus: async () => {
    reads.count++
    return { path: '/plain/.git', exists: false, reason: 'missing' }
  }
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('shares one missing marker read across editor remounts', async () => {
  vi.useFakeTimers()
  const file = makeOpenFile({
    id: '/plain/a.ts',
    filePath: '/plain/a.ts',
    relativePath: 'a.ts',
    worktreeId: folderWorkspaceKey('plain')
  })
  for (let i = 0; i < 10; i++) {
    const panel = renderHook(() => useFolderGitMarkerPresent(file, true))
    await act(async () => {})
    expect(panel.result.current).toBe(false)
    panel.unmount()
  }
  expect(reads.count).toBe(1)
})
