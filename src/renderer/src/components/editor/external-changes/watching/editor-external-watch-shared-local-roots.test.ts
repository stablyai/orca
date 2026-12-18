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

  it('does not release an editor-held local root when an auxiliary consumer unmounts and revalidates on acquire', async () => {
    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    expect(watchWorktree).toHaveBeenCalledTimes(1)

    await acquireSharedLocalWatchRoot('/repo')
    expect(watchWorktree).toHaveBeenCalledTimes(2)

    releaseSharedLocalWatchRoot('/repo')
    expect(unwatchWorktree).not.toHaveBeenCalled()

    releaseWatchRoot(editorRoots, localWatchRoot('/repo'))
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })

  it('delivers deferred handover events when the final auxiliary consumer releases a shared watch', async () => {
    const queuedPayload = {
      worktreePath: '/repo',
      events: [{ kind: 'update' as const, absolutePath: '/repo/file.md' }]
    }
    unwatchWorktree.mockResolvedValueOnce(queuedPayload)

    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    await acquireSharedLocalWatchRoot('/repo')

    const onHandOver = vi.fn()
    releaseWatchRoot(editorRoots, localWatchRoot('/repo'), onHandOver)
    // Repeated release/reacquire with the same callback must still fire it only once on final unwatch.
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    releaseWatchRoot(editorRoots, localWatchRoot('/repo'), onHandOver)
    expect(unwatchWorktree).not.toHaveBeenCalled()

    releaseSharedLocalWatchRoot('/repo')
    expect(unwatchWorktree).toHaveBeenCalledWith({
      worktreePath: '/repo',
      connectionId: undefined,
      handOver: true
    })
    await vi.waitFor(() => {
      expect(onHandOver).toHaveBeenCalledTimes(1)
      expect(onHandOver).toHaveBeenCalledWith(queuedPayload)
    })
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
