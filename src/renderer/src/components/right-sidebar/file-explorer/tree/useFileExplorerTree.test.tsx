// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as DirectoryListingModule from './file-explorer-directory-listing'
import type { FileExplorerDirectoryListing } from './file-explorer-directory-listing'
import type { FileExplorerTreeRefreshOutcome } from './file-explorer-types'

type HeldRead = {
  dirPath: string
  resolve: (listing: FileExplorerDirectoryListing) => void
  reject: (error: Error) => void
}
const reads = vi.hoisted(() => {
  const state: { pending: HeldRead[]; started: string[] } = { pending: [], started: [] }
  return state
})
vi.mock('./file-explorer-directory-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoryListingModule>()),
  readFileExplorerDirectory: (_worktreeId: unknown, _worktreePath: unknown, dirPath: string) => {
    reads.started.push(dirPath)
    return new Promise<FileExplorerDirectoryListing>((resolve, reject) =>
      reads.pending.push({ dirPath, resolve, reject })
    )
  }
}))

import { useFileExplorerTree } from './useFileExplorerTree'

afterEach(() => {
  cleanup()
  reads.pending.length = 0
  reads.started.length = 0
})

function takeRead(dirPath: string, which: 'oldest' | 'newest' = 'oldest'): HeldRead {
  const index =
    which === 'oldest'
      ? reads.pending.findIndex((read) => read.dirPath === dirPath)
      : reads.pending.findLastIndex((read) => read.dirPath === dirPath)
  if (index < 0) {
    throw new Error(`no pending read of ${dirPath}`)
  }
  return reads.pending.splice(index, 1)[0]
}

function listing(names: string[]): FileExplorerDirectoryListing {
  return {
    entries: names.map((name) => ({ name, isDirectory: !name.includes('.'), isSymlink: false })),
    operationOwner: { kind: 'local' }
  }
}

function answer(read: HeldRead, names: string[]): Promise<void> {
  return act(async () => read.resolve(listing(names)))
}

type Props = { worktreeId: string; worktreePath: string; expanded: Set<string> }

function mount(props: Props) {
  const hook = renderHook(
    (current: Props) =>
      useFileExplorerTree(current.worktreePath, current.expanded, current.worktreeId),
    {
      initialProps: props
    }
  )
  act(() => hook.result.current.resetAndLoad())
  return hook
}

/** Lists W1 with `src` cached, visits W2, then returns so W1's snapshot is restored. */
async function returnToRestoredSnapshot(id: string, expanded: Set<string>) {
  const w1 = { worktreeId: `${id}-1`, worktreePath: '/repo', expanded }
  const hook = mount(w1)
  await answer(takeRead('/repo'), ['src'])
  act(() => {
    void hook.result.current.loadDir('/repo/src', 0)
  })
  await answer(takeRead('/repo/src'), ['a.ts'])
  hook.rerender({ worktreeId: `${id}-2`, worktreePath: '/other', expanded: new Set() })
  act(() => hook.result.current.resetAndLoad())
  await answer(takeRead('/other'), ['b.ts'])
  hook.rerender(w1)
  const seenAtSettle: boolean[] = []
  hook.result.current.subscribeRestoreSettled(() =>
    seenAtSettle.push(hook.result.current.hasUnverifiedRestore())
  )
  act(() => hook.result.current.resetAndLoad())
  return { hook, seenAtSettle }
}

describe('useFileExplorerTree refresh fences', () => {
  it('ends superseded when a forced read lists an expanded dir first, keeping the newer listing', async () => {
    const hook = mount({
      worktreeId: 'fence-1',
      worktreePath: '/repo',
      expanded: new Set(['/repo/src'])
    })
    await answer(takeRead('/repo'), ['src'])

    let outcome: Promise<FileExplorerTreeRefreshOutcome> | undefined
    act(() => {
      outcome = hook.result.current.refreshTree({ canStartRead: () => true })
    })
    await answer(takeRead('/repo'), ['src'])
    const heldWaveRead = takeRead('/repo/src')
    act(() => {
      void hook.result.current.refreshDir('/repo/src')
    })
    await answer(takeRead('/repo/src'), ['b.ts'])
    await answer(heldWaveRead, ['a.ts'])

    await expect(outcome).resolves.toBe('superseded')
    expect(hook.result.current.dirCache['/repo/src'].children.map((node) => node.name)).toEqual([
      'b.ts'
    ])
    expect(hook.result.current.loadingDirPaths.size).toBe(0)
  })

  it('starts no expanded read once the caller stops admitting reads', async () => {
    const hook = mount({
      worktreeId: 'fence-2',
      worktreePath: '/repo',
      expanded: new Set(['/repo/src'])
    })
    await answer(takeRead('/repo'), ['src'])

    let outcome: Promise<FileExplorerTreeRefreshOutcome> | undefined
    act(() => {
      outcome = hook.result.current.refreshTree({ canStartRead: () => false })
    })
    await answer(takeRead('/repo'), ['src'])

    await expect(outcome).resolves.toBe('superseded')
    expect(reads.started.filter((dirPath) => dirPath === '/repo/src')).toEqual([])
  })

  it('reports a root failure only for the refresh whose read failed', async () => {
    const hook = mount({ worktreeId: 'fence-3', worktreePath: '/repo', expanded: new Set() })
    await answer(takeRead('/repo'), ['src'])

    let outcome: Promise<FileExplorerTreeRefreshOutcome> | undefined
    act(() => {
      outcome = hook.result.current.refreshTree()
    })
    const heldRefreshRead = takeRead('/repo')
    let newer: Promise<FileExplorerTreeRefreshOutcome> | undefined
    act(() => {
      newer = hook.result.current.refreshTree()
    })
    await act(async () => takeRead('/repo').reject(new Error('EACCES')))
    await answer(heldRefreshRead, ['src'])

    await expect(newer).resolves.toBe('root-unreadable')
    await expect(outcome).resolves.toBe('superseded')
  })
})

describe('restored snapshot verification', () => {
  it('stays owed, without a recovery notice, after an unreadable restore until a full refresh verifies it', async () => {
    const { hook, seenAtSettle } = await returnToRestoredSnapshot('restore-1', new Set())
    await act(async () => takeRead('/repo').reject(new Error('EACCES')))
    expect(hook.result.current.hasUnverifiedRestore()).toBe(true)
    // An unreadable root waits for reconnect or the next event instead of retrying a dead host.
    expect(seenAtSettle).toEqual([])

    let outcome: Promise<FileExplorerTreeRefreshOutcome> | undefined
    act(() => {
      outcome = hook.result.current.refreshTree()
    })
    await answer(takeRead('/repo'), ['src'])
    await expect(outcome).resolves.toBe('refreshed')
    expect(hook.result.current.hasUnverifiedRestore()).toBe(false)
  })

  it('reports a restore whose root read a newer read superseded, with no folder expanded', async () => {
    const { hook, seenAtSettle } = await returnToRestoredSnapshot('restore-2', new Set())
    const restoreRead = takeRead('/repo')
    act(() => {
      void hook.result.current.refreshDir('/repo')
    })
    await answer(takeRead('/repo'), ['src'])
    await answer(restoreRead, ['src'])

    expect(seenAtSettle).toEqual([true])
  })

  it('reports a restore whose expanded read a newer read superseded', async () => {
    const { hook, seenAtSettle } = await returnToRestoredSnapshot(
      'restore-3',
      new Set(['/repo/src'])
    )
    await answer(takeRead('/repo'), ['src'])
    const restoreRead = takeRead('/repo/src')
    act(() => {
      void hook.result.current.refreshDir('/repo/src')
    })
    await answer(takeRead('/repo/src', 'newest'), ['c.ts'])
    await answer(restoreRead, ['a.ts'])

    expect(seenAtSettle).toEqual([true])
  })
})
