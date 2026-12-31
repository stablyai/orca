import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileExplorerWatchRefreshScheduler } from './file-explorer-watch-refresh-scheduler'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a dir wave with more reads than slots', () => {
  it('skips a waiting read whose subtree is cancelled, and runs the rest', async () => {
    const started: string[] = []
    const held: (() => void)[] = []
    const scheduler = createFileExplorerWatchRefreshScheduler({
      refreshTree: async () => 'refreshed',
      refreshDir: (dirPath) => {
        started.push(dirPath)
        return new Promise<void>((resolve) => held.push(resolve))
      },
      refreshDirGroup: async (dirPaths) => {
        started.push(...dirPaths)
      },
      isCoveredByFullRefresh: () => false,
      dirConcurrency: 1,
      getLoadSession: () => 1,
      isAdmissible: () => true,
      getWaveToken: () => 0,
      onFullRefreshSettled: () => {}
    })
    for (const dirPath of ['/r/a', '/r/b/x', '/r/c']) {
      scheduler.requestDirRefresh(dirPath)
    }
    scheduler.requestDirRefresh('/r/b/link', true)
    scheduler.requestDirRefresh('/r/link', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual(['/r/a'])

    scheduler.cancelSubtrees(new Set(['/r/b']))
    held[0]()
    await vi.advanceTimersByTimeAsync(0)
    held[1]?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(started).toEqual(['/r/a', '/r/c', '/r/link'])
  })
})

describe('a full refresh cancelled before its turn', () => {
  it('settles once as dropped and never reads', async () => {
    const settled: unknown[][] = []
    let treeRefreshes = 0
    const scheduler = createFileExplorerWatchRefreshScheduler({
      refreshTree: async () => {
        treeRefreshes++
        return 'refreshed'
      },
      refreshDir: async () => undefined,
      refreshDirGroup: async () => undefined,
      isCoveredByFullRefresh: () => false,
      dirConcurrency: 1,
      getLoadSession: () => 7,
      isAdmissible: () => true,
      getWaveToken: () => 3,
      onFullRefreshSettled: (...args) => {
        settled.push(args)
      }
    })
    expect(scheduler.requestFullRefresh()).toBe(true)

    expect(scheduler.cancel()).toBe(true)
    await vi.advanceTimersByTimeAsync(0)

    expect(settled).toEqual([['dropped', 7, false, 3]])
    expect(treeRefreshes).toBe(0)
  })
})
