import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acquireSharedLocalWatchRoot,
  acquireWatchRoot,
  localWatchRoot,
  releaseSharedLocalWatchRoot,
  releaseWatchRoot,
  resetSharedLocalWatchRootsForTests,
  type HeldWatchRoots
} from './editor-external-watch-local-roots'

describe('shared local watch roots ref-counting', () => {
  const watchWorktree = vi.fn().mockResolvedValue('watching')
  const unwatchWorktree = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    resetSharedLocalWatchRootsForTests()
    watchWorktree.mockClear()
    unwatchWorktree.mockClear()
    Object.defineProperty(globalThis, 'window', {
      value: { api: { fs: { watchWorktree, unwatchWorktree } } },
      configurable: true
    })
  })

  afterEach(() => {
    resetSharedLocalWatchRootsForTests()
  })

  it('does not release an editor-held local root when an auxiliary consumer unmounts', async () => {
    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    expect(watchWorktree).toHaveBeenCalledTimes(1)

    await acquireSharedLocalWatchRoot('/repo')
    expect(watchWorktree).toHaveBeenCalledTimes(1)

    releaseSharedLocalWatchRoot('/repo')
    expect(unwatchWorktree).not.toHaveBeenCalled()

    releaseWatchRoot(editorRoots, localWatchRoot('/repo'))
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })

  it('keeps a shared local root watched until both editor and auxiliary consumers release it', async () => {
    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    await acquireSharedLocalWatchRoot('/repo')

    releaseWatchRoot(editorRoots, localWatchRoot('/repo'))
    expect(unwatchWorktree).not.toHaveBeenCalled()

    releaseSharedLocalWatchRoot('/repo')
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })

  it('watches and unwatches standalone auxiliary local roots cleanly', async () => {
    await acquireSharedLocalWatchRoot('/attached')
    expect(watchWorktree).toHaveBeenCalledTimes(1)
    releaseSharedLocalWatchRoot('/attached')
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })
})
