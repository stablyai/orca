// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import type { FsChangeEvent } from '../../../../../shared/file-watch/filesystem-change-event'
import {
  blobUrlCache,
  cacheLocalImageBlob,
  resetLocalImageCacheState,
  subscribeToLocalImageCacheKey
} from './local-image-src-cache'
import { getLocalImageCacheKey } from './local-image-src-path'
import { readLocalImagePreview } from './local-image-src-reader'
import { acquireLocalImageSrcLease, loadLocalImageAbsolutePath } from './useLocalImageSrc'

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

it('reads a changed image once more after its running read, and leaves other reads running', async () => {
  const finishReads: (() => void)[] = []
  vi.mocked(readLocalImagePreview).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishReads.push(() => resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' }))
      })
  )
  const key = getLocalImageCacheKey('/worktree/fig.png')
  const firstRead = loadLocalImageAbsolutePath('/worktree/fig.png')
  const otherRead = loadLocalImageAbsolutePath('/worktree/other.png')
  subscribeToLocalImageCacheKey(key, () => void loadLocalImageAbsolutePath('/worktree/fig.png'))

  for (let change = 0; change < 3; change += 1) {
    changeFiles('/worktree', [
      { kind: 'update', absolutePath: '/worktree/fig.png' },
      { kind: 'update', absolutePath: '/worktree/unused.png' }
    ])
  }
  expect(readLocalImagePreview).toHaveBeenCalledTimes(2)

  finishReads[0]()
  const firstUrl = await firstRead
  expect(blobUrlCache.get(key)).toBe(firstUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(3)

  const lastRead = loadLocalImageAbsolutePath('/worktree/fig.png')
  finishReads[1]()
  finishReads[2]()
  const lastUrl = await lastRead
  expect(lastUrl).toMatch(/^blob:/)
  expect(lastUrl).not.toBe(firstUrl)
  expect(blobUrlCache.get(key)).toBe(lastUrl)
  expect(await otherRead).toMatch(/^blob:/)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(3)
})

it('keeps the running read of a pinned image that nothing listens to', async () => {
  let finishRead = (): void => {}
  vi.mocked(readLocalImagePreview).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRead = () => resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
      })
  )
  const release = acquireLocalImageSrcLease('slide.png', '/worktree/notes.md')
  const read = loadLocalImageAbsolutePath('/worktree/slide.png')

  changeFiles('/worktree', [{ kind: 'update', absolutePath: '/worktree/slide.png' }])
  finishRead()

  expect(await read).toMatch(/^blob:/)
  release?.()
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
