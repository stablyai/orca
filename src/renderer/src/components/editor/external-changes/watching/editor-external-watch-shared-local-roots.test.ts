import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeldWatchRoots } from './editor-external-watch-local-roots'

async function loadLocalWatchRoots() {
  return import('./editor-external-watch-local-roots')
}

describe('shared local watch roots ref-counting', () => {
  const watchWorktree = vi.fn().mockResolvedValue('watching')
  const unwatchWorktree = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.resetModules()
    watchWorktree.mockClear()
    unwatchWorktree.mockClear()
    Object.defineProperty(globalThis, 'window', {
      value: { api: { fs: { watchWorktree, unwatchWorktree } } },
      configurable: true
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not release an editor-held local root when an auxiliary consumer unmounts and revalidates on acquire', async () => {
    const {
      acquireSharedLocalWatchRoot,
      acquireWatchRoot,
      localWatchRoot,
      releaseSharedLocalWatchRoot,
      releaseWatchRoot
    } = await loadLocalWatchRoots()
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
    const {
      acquireSharedLocalWatchRoot,
      acquireWatchRoot,
      localWatchRoot,
      releaseSharedLocalWatchRoot,
      releaseWatchRoot
    } = await loadLocalWatchRoots()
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
    const {
      acquireSharedLocalWatchRoot,
      acquireWatchRoot,
      localWatchRoot,
      releaseSharedLocalWatchRoot,
      releaseWatchRoot
    } = await loadLocalWatchRoots()
    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/repo'), () => {})
    await acquireSharedLocalWatchRoot('/repo')

    releaseWatchRoot(editorRoots, localWatchRoot('/repo'))
    expect(unwatchWorktree).not.toHaveBeenCalled()

    releaseSharedLocalWatchRoot('/repo')
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })

  it('watches and unwatches standalone auxiliary local roots cleanly', async () => {
    const { acquireSharedLocalWatchRoot, releaseSharedLocalWatchRoot } = await loadLocalWatchRoots()
    await acquireSharedLocalWatchRoot('/attached')
    expect(watchWorktree).toHaveBeenCalledTimes(1)
    releaseSharedLocalWatchRoot('/attached')
    expect(unwatchWorktree).toHaveBeenCalledTimes(1)
  })

  it('reacquires auxiliary-only local watch roots after backend restart without duplicating editor roots', async () => {
    const {
      acquireSharedLocalWatchRoot,
      acquireWatchRoot,
      localWatchRoot,
      reacquireLocalWatchRoots
    } = await loadLocalWatchRoots()
    const editorRoots: HeldWatchRoots = new Map()
    await acquireWatchRoot(editorRoots, localWatchRoot('/shared'), () => {})
    await acquireSharedLocalWatchRoot('/shared')
    await acquireSharedLocalWatchRoot('/sidebar-only')
    watchWorktree.mockClear()

    const settled: [string, string][] = []
    reacquireLocalWatchRoots(
      editorRoots,
      () => {},
      (worktreePath, status) => {
        settled.push([worktreePath, status])
      }
    )

    expect(watchWorktree).toHaveBeenCalledTimes(2)
    expect(watchWorktree).toHaveBeenCalledWith({ worktreePath: '/shared', connectionId: undefined })
    expect(watchWorktree).toHaveBeenCalledWith({
      worktreePath: '/sidebar-only',
      connectionId: undefined
    })
    await vi.waitFor(() => {
      expect(settled).toHaveLength(2)
      expect(settled).toEqual(
        expect.arrayContaining([
          ['/shared', 'watching'],
          ['/sidebar-only', 'watching']
        ])
      )
    })
  })
})
