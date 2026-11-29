import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import { UsageWorktreeHistory } from './usage-worktree-history'

type MetaRecord = Record<string, { displayName: string }>

function createMockStore(initialMeta: MetaRecord = {}) {
  const meta: MetaRecord = { ...initialMeta }
  const listeners = new Set<(write: { worktreeId: string }) => void>()
  return {
    getRepos: () => [],
    getAllWorktreeMeta: () => meta,
    onWorktreeMetaWritten: (listener: (write: { worktreeId: string }) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emitWrite(worktreeId: string, displayName: string) {
      meta[worktreeId] = { displayName }
      for (const listener of listeners) {
        listener({ worktreeId })
      }
    },
    listenerCount: () => listeners.size
  }
}

const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeHistoryFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-worktree-history-'))
  roots.push(dir)
  return join(dir, 'orca-usage-worktree-history.json')
}

describe('UsageWorktreeHistory', () => {
  it('coalesces bursty onWorktreeMetaWritten updates into a single write', async () => {
    vi.useFakeTimers()
    const file = makeHistoryFile()
    const store = createMockStore()
    const writeSpy = vi.spyOn(UsageCacheSnapshotWriter.prototype, 'write')
    const history = new UsageWorktreeHistory(store, file)
    await history.whenLoaded()

    store.emitWrite('repo::/wt-1', 'wt-1')
    store.emitWrite('repo::/wt-2', 'wt-2')
    store.emitWrite('repo::/wt-3', 'wt-3')
    store.emitWrite('repo::/wt-2', 'wt-2-renamed')

    expect(writeSpy).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(250)
    await history.flush()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved).toEqual({
      schemaVersion: 1,
      worktrees: [
        ['repo::/wt-1', 'wt-1'],
        ['repo::/wt-2', 'wt-2-renamed'],
        ['repo::/wt-3', 'wt-3']
      ]
    })
    history.dispose()
  })

  it('skips redundant rewrites when serialized state returns to what is already on disk', async () => {
    vi.useFakeTimers()
    const file = makeHistoryFile()
    writeFileSync(
      file,
      JSON.stringify({ schemaVersion: 1, worktrees: [['repo::/wt-1', 'original']] })
    )
    const store = createMockStore({ 'repo::/wt-1': { displayName: 'original' } })
    const writeSpy = vi.spyOn(UsageCacheSnapshotWriter.prototype, 'write')
    const history = new UsageWorktreeHistory(store, file)
    await history.whenLoaded()

    expect(writeSpy).not.toHaveBeenCalled()

    store.emitWrite('repo::/wt-1', 'temporary')
    store.emitWrite('repo::/wt-1', 'original')

    await vi.advanceTimersByTimeAsync(250)
    await history.flush()

    expect(writeSpy).not.toHaveBeenCalled()
    history.dispose()
  })

  it('flushes pending writes immediately on shutdown and unsubscribes on dispose', async () => {
    vi.useFakeTimers()
    const file = makeHistoryFile()
    const store = createMockStore()
    const writeSpy = vi.spyOn(UsageCacheSnapshotWriter.prototype, 'write')
    const history = new UsageWorktreeHistory(store, file)
    await history.whenLoaded()

    store.emitWrite('repo::/wt-1', 'flushed-early')
    expect(writeSpy).not.toHaveBeenCalled()

    await history.flush()
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      schemaVersion: 1,
      worktrees: [['repo::/wt-1', 'flushed-early']]
    })

    history.dispose()
    expect(store.listenerCount()).toBe(0)
    store.emitWrite('repo::/wt-2', 'after-dispose')
    await vi.advanceTimersByTimeAsync(250)
    await history.flush()
    expect(writeSpy).toHaveBeenCalledTimes(1)
  })
})
