// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { retainNativeChatHostOutage } from '@/runtime/native-chat/status/native-chat-host-outage-latch'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import type { FsChangeEvent } from '../../../../../shared/file-watch/filesystem-change-event'
import {
  blobUrlCache,
  cacheLocalImageBlob,
  inFlightBlobUrlLoads,
  invalidateLocalImageCache,
  resetLocalImageCacheState,
  subscribeToLocalImageCacheKey
} from './local-image-src-cache'
import { getLocalImageCacheKey } from './local-image-src-path'
import { readLocalImagePreview } from './local-image-src-reader'
import { acquireLocalImageSrcLease, loadLocalImageAbsolutePath } from './useLocalImageSrc'

const connections = new Map<string, (state: string) => void>()
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  subscribeRuntimeHostConnectionState(id: string, update: (state: string) => void) {
    connections.set(id, update)
    update('connected')
    return () => connections.delete(id)
  }
}))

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

it('joins an in-flight first read on focus while preserving pending changes and normal mutable refresh', async () => {
  const finishReads: (() => void)[] = []
  vi.mocked(readLocalImagePreview).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishReads.push(() => resolve({ content: 'AAAA', isBinary: true, mimeType: 'image/png' }))
      })
  )

  const coldKey = getLocalImageCacheKey('/worktree/cold.png')
  const cachedKey = getLocalImageCacheKey('/worktree/cached.png')
  cacheLocalImageBlob(cachedKey, 'blob:old-cached', 100)
  // Start a first read for the uncached image and a reread for the already-cached image.
  const coldFirst = loadLocalImageAbsolutePath('/worktree/cold.png')
  subscribeToLocalImageCacheKey(
    coldKey,
    () => void loadLocalImageAbsolutePath('/worktree/cold.png')
  )
  let cachedReread: Promise<string | null> | undefined
  subscribeToLocalImageCacheKey(cachedKey, () => {
    cachedReread ??= loadLocalImageAbsolutePath('/worktree/cached.png')
  })
  changeFiles('/worktree', [
    { kind: 'update', absolutePath: '/worktree/cold.png' },
    { kind: 'update', absolutePath: '/worktree/cached.png' }
  ])
  expect(cachedReread).toBeDefined()

  // Focus keeps only the uncached first read (and its pending file change), dropping cached pixels and their reread.
  window.dispatchEvent(new Event('focus'))
  expect(blobUrlCache.has(cachedKey)).toBe(false)
  expect(inFlightBlobUrlLoads.has(cachedKey)).toBe(false)
  expect(loadLocalImageAbsolutePath('/worktree/cold.png')).toBe(coldFirst)

  // Finishing the kept first read populates the cache and then triggers the preserved pending reread once.
  finishReads[0]()
  const coldUrl = await coldFirst
  expect(coldUrl).toMatch(/^blob:/)
  expect(blobUrlCache.get(coldKey)).toBe(coldUrl)
  expect(readLocalImagePreview).toHaveBeenCalledTimes(3)

  // The dropped reread for the previously cached image resolves null and never repopulates the cache.
  finishReads[1]()
  expect(await cachedReread).toBeNull()
  expect(blobUrlCache.has(cachedKey)).toBe(false)

  // Explicit invalidation still drops an uncached in-flight read.
  const explicitKey = getLocalImageCacheKey('/worktree/explicit.png')
  const explicitRead = loadLocalImageAbsolutePath('/worktree/explicit.png')
  invalidateLocalImageCache()
  expect(inFlightBlobUrlLoads.has(explicitKey)).toBe(false)
  finishReads[2]()
  finishReads[3]()
  expect(await explicitRead).toBeNull()
})

it('recovers a pasted image when its interrupted read fails after the host returns', async () => {
  const path = '/agent-session-attachments/00000000-0000-0000-0000-000000000001/paste.png'
  const context = {
    target: { kind: 'environment', environmentId: 'host' } as const,
    worktreeId: null,
    worktreePath: null
  }
  const access = { kind: 'chat-image' } as const
  const key = getLocalImageCacheKey(path, null, context, access)
  const read = () => loadLocalImageAbsolutePath(path, null, context, access)
  const interrupted = Promise.withResolvers<never>()
  vi.mocked(readLocalImagePreview)
    .mockReturnValueOnce(interrupted.promise)
    .mockResolvedValue({ content: 'AAAA', isBinary: true, mimeType: 'image/png' })
  let recovery: Promise<string | null> | undefined
  const release = retainNativeChatHostOutage('host')
  subscribeToLocalImageCacheKey(key, () => {
    if (!blobUrlCache.has(key)) {
      recovery = read()
    }
  })
  const first = read()
  connections.get('host')?.('reconnecting')
  connections.get('host')?.('workspace-window-closed')
  connections.get('host')?.('connected')
  release()
  interrupted.reject(new Error('disconnected'))
  expect(await first).toBeNull()
  expect(await recovery).toMatch(/^blob:/)
  expect(blobUrlCache.get(key)).toBe(await recovery)
})
