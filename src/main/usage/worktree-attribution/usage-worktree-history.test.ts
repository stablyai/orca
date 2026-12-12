import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import { UsageWorktreeHistory } from './usage-worktree-history'
import { readUsageWorktreeCatalog } from './usage-worktree-metadata'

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

  it('attributes local non-git folder workspaces without duplicating repos or including remote folders', async () => {
    const file = makeHistoryFile()
    const baseStore = createMockStore()
    const history = new UsageWorktreeHistory(
      {
        ...baseStore,
        getRepos: () => [
          {
            id: 'repo-1',
            path: '/work/git-repo',
            displayName: 'git-repo',
            badgeColor: '#000',
            addedAt: 1
          }
        ],
        getProjectGroups: () => [
          { id: 'pg-1' },
          { id: 'pg-remote', executionHostId: 'runtime:env-1' }
        ],
        getFolderWorkspaces: () => [
          {
            id: 'fw-local',
            projectGroupId: 'pg-1',
            name: 'Plain Notes',
            folderPath: '/work/plain-notes'
          },
          {
            id: 'fw-dup',
            projectGroupId: 'pg-1',
            name: 'Dup Git Repo',
            folderPath: '/work/git-repo'
          },
          {
            id: 'fw-remote',
            projectGroupId: 'pg-1',
            name: 'Remote Folder',
            folderPath: '/srv/remote-folder',
            connectionId: 'ssh-1'
          },
          {
            id: 'fw-remote-host',
            projectGroupId: 'pg-1',
            name: 'SSH Host Folder',
            folderPath: '/srv/ssh-folder',
            executionHostId: 'ssh:box-1'
          },
          {
            id: 'fw-remote-group',
            projectGroupId: 'pg-remote',
            name: 'Remote Group Folder',
            folderPath: '/srv/group-folder'
          }
        ]
      },
      file
    )

    const catalog = await readUsageWorktreeCatalog(history)
    expect(catalog.repoIds).toEqual(['repo-1', 'folder:fw-local'])
    expect(new Map(catalog.worktreesByRepo).get('folder:fw-local')).toEqual([
      { worktreeId: 'folder:fw-local', path: '/work/plain-notes', displayName: 'Plain Notes' }
    ])
    history.dispose()
  })
})
