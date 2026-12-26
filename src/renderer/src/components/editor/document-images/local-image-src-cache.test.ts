// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import type { FsChangeEvent } from '../../../../../shared/file-watch/filesystem-change-event'
import {
  blobUrlCache,
  cacheLocalImageBlob,
  resetLocalImageCacheState
} from './local-image-src-cache'
import { getLocalImageCacheKey } from './local-image-src-path'
import { readLocalImagePreview } from './local-image-src-reader'
import { loadLocalImageAbsolutePath } from './useLocalImageSrc'

vi.mock('./local-image-src-reader', () => ({ readLocalImagePreview: vi.fn() }))

afterEach(() => {
  resetLocalImageCacheState()
  vi.mocked(readLocalImagePreview).mockReset()
})

function changeFiles(worktreePath: string, events: FsChangeEvent[]): void {
  window.dispatchEvent(
    new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
      detail: { runtimeEnvironmentId: null, payload: { worktreePath, events } }
    })
  )
}

it('never caches bytes read before the file changed, and leaves other reads running', async () => {
  const finishReads: (() => void)[] = []
  vi.mocked(readLocalImagePreview).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishReads.push(() => resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' }))
      })
  )
  const staleRead = loadLocalImageAbsolutePath('/worktree/fig.png')
  const otherRead = loadLocalImageAbsolutePath('/worktree/other.png')

  changeFiles('/worktree', [
    { kind: 'update', absolutePath: '/worktree/fig.png' },
    { kind: 'update', absolutePath: '/worktree/unused.png' }
  ])
  const freshRead = loadLocalImageAbsolutePath('/worktree/fig.png')
  for (const finish of finishReads) {
    finish()
  }

  expect(await staleRead).toBeNull()
  expect(await otherRead).toMatch(/^blob:/)
  expect(await freshRead).toBe(blobUrlCache.get(getLocalImageCacheKey('/worktree/fig.png')))
  expect(await freshRead).toMatch(/^blob:/)
})

it('matches changed paths without case on Windows and with case elsewhere', () => {
  const windowsKey = getLocalImageCacheKey('C:\\Worktree\\Diagram.PNG')
  const posixKey = getLocalImageCacheKey('/worktree/Diagram.PNG')
  cacheLocalImageBlob(windowsKey, 'blob:windows', 100)
  cacheLocalImageBlob(posixKey, 'blob:posix', 100)

  changeFiles('c:/worktree', [{ kind: 'update', absolutePath: 'c:/worktree/diagram.png' }])
  changeFiles('/worktree', [{ kind: 'update', absolutePath: '/worktree/diagram.png' }])

  expect([...blobUrlCache.keys()]).toEqual([posixKey])
})
