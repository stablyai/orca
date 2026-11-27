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
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual(['/r/a'])

    scheduler.cancelSubtrees(new Set(['/r/b']))
    held[0]()
    await vi.advanceTimersByTimeAsync(0)
    held[1]?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(started).toEqual(['/r/a', '/r/c'])
  })
})
