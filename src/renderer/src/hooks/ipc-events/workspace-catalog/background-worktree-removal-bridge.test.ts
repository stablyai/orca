// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every test assigns a store before the mocked module reads it.
const holder = vi.hoisted(() => ({ store: null as unknown as ReturnType<typeof createTestStore> }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => holder.store.getState(),
    setState: (...args: Parameters<typeof holder.store.setState>) => holder.store.setState(...args),
    subscribe: (...args: Parameters<typeof holder.store.subscribe>) =>
      holder.store.subscribe(...args)
  }
}))

import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useDeleteWorktreeDialogDismissal } from '@/components/sidebar/workspace-actions/deletion/use-delete-worktree-dialog-dismissal'
import { runWorktreeDeletesInParallel } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-execution'
import { reconcileHostWorktreeRemovals } from './background-worktree-removal-bridge'

const LOCAL: ExecutionHostId = 'local'

function ids(name: string) {
  const id = `repo1::/repo1-${name}`
  return { id, path: `/repo1-${name}`, key: composeWorktreeHostIdentity(LOCAL, id) }
}

function liveOwned(attemptId: number): WorktreeDeleteState {
  return {
    isDeleting: true,
    phase: 'deleting',
    executionHostId: LOCAL,
    error: null,
    canForceDelete: false,
    forceDeleteReason: null,
    attemptId
  }
}

function finishedOwned(
  attemptId: number,
  error = 'Refusing to remove worktree'
): WorktreeDeleteState {
  return {
    isDeleting: false,
    executionHostId: LOCAL,
    error,
    canForceDelete: true,
    forceDeleteReason: 'running-agent-session',
    sessionRefusal: true,
    attemptId
  }
}

function listing(rows: (Partial<Worktree> & { id: string })[]): void {
  holder.store.setState({
    worktreesByRepo: {
      repo1: rows.map((row) => makeWorktree({ repoId: 'repo1', hostId: LOCAL, ...row }))
    }
  })
}

function setRow(key: string, row: WorktreeDeleteState | undefined): void {
  holder.store.setState((s) => {
    const next = { ...s.deleteStateByWorktreeId }
    if (row) {
      next[key] = row
    } else {
      delete next[key]
    }
    return { deleteStateByWorktreeId: next }
  })
}

function row(key: string): WorktreeDeleteState | undefined {
  return holder.store.getState().deleteStateByWorktreeId[key]
}

/** The host lists the row as removing; the bridge marks and tracks it. */
function trackRemoving(name: string) {
  const target = ids(name)
  holder.store = createTestStore()
  seedStore(holder.store, {})
  listing([{ id: target.id, path: target.path, removing: true }])
  reconcileHostWorktreeRemovals(holder.store)
  expect(row(target.key)).toMatchObject({ isDeleting: true, error: null })
  expect(row(target.key)?.attemptId).toBeUndefined()
  return target
}

afterEach(() => vi.clearAllMocks())

describe('host reconciliation never settles an attempt-owned row', () => {
  it.each([
    ['catalog loss', null],
    ['a listed removal error', { removalError: 'Failed to delete worktree' }],
    ['a listed unmarked row', {}]
  ] as const)('keeps a live owned row through %s', (name, listed) => {
    const target = trackRemoving(`owned-${name.replace(/\s/g, '-')}`)
    const owned = liveOwned(11)
    setRow(target.key, owned)
    listing(listed ? [{ id: target.id, path: target.path, ...listed }] : [])
    reconcileHostWorktreeRemovals(holder.store)
    expect(row(target.key)).toBe(owned)
  })

  it('keeps a finished owned refusal through a stale removing listing', () => {
    const target = ids('stale-removing')
    holder.store = createTestStore()
    seedStore(holder.store, {})
    const owned = finishedOwned(14)
    setRow(target.key, owned)
    listing([{ id: target.id, path: target.path, removing: true }])
    reconcileHostWorktreeRemovals(holder.store)
    expect(row(target.key)).toBe(owned)
    listing([{ id: target.id, path: target.path }])
    reconcileHostWorktreeRemovals(holder.store)
    expect(row(target.key)).toBe(owned)
  })

  it('still clears a tokenless marked row once the host stops listing it', () => {
    const target = trackRemoving('tokenless')
    listing([])
    reconcileHostWorktreeRemovals(holder.store)
    expect(row(target.key)).toBeUndefined()
  })

  it('clears the exact tracked key, never an owned row a hostless record resolves to', () => {
    const target = trackRemoving('hostless')
    const ownedBare = liveOwned(12)
    delete ownedBare.executionHostId
    setRow(target.id, ownedBare)
    // The listing loses the row; a hostless detected record would re-resolve the id to its bare key.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only the listing and these detected-record fields.
    holder.store.setState({
      worktreesByRepo: { repo1: [] },
      detectedWorktreesByRepo: {
        repo1: {
          repoId: 'repo1',
          authoritative: true,
          source: 'git',
          worktrees: [
            {
              ...makeWorktree({ id: target.id, repoId: 'repo1', path: target.path }),
              ownership: 'orca',
              selectedCheckout: false,
              visible: true
            }
          ]
        }
      }
    } as unknown as Partial<AppState>)
    reconcileHostWorktreeRemovals(holder.store)
    expect(row(target.key)).toBeUndefined()
    expect(row(target.id)).toBe(ownedBare)
  })

  it('clears a bridge-written failure but not an owned row with the same text', () => {
    for (const owned of [false, true]) {
      const target = ids(owned ? 'failure-owned' : 'failure-bridge')
      holder.store = createTestStore()
      seedStore(holder.store, {})
      listing([{ id: target.id, path: target.path, removalError: 'hook refused' }])
      reconcileHostWorktreeRemovals(holder.store)
      expect(row(target.key)).toMatchObject({ isDeleting: false, error: 'hook refused' })
      const ownedRow = finishedOwned(13, 'hook refused')
      if (owned) {
        setRow(target.key, ownedRow)
      }
      listing([{ id: target.id, path: target.path }])
      reconcileHostWorktreeRemovals(holder.store)
      expect(row(target.key)).toBe(owned ? ownedRow : undefined)
    }
  })
})

describe('delayed clears skip attempt-owned rows; deliberate ones skip only live attempts', () => {
  it.each([
    [
      'tokenless',
      { isDeleting: true, error: null, canForceDelete: false, forceDeleteReason: null },
      true,
      true
    ],
    ['owned and live', liveOwned(21), false, false],
    ['owned and finished', finishedOwned(22), false, true]
  ] as const)('a %s row', (_name, state, delayedClears, deliberateClears) => {
    const target = ids('contract')
    for (const [options, clears] of [
      [{ unlessOwned: true }, delayedClears],
      [{ unlessOwnedByLiveAttempt: true }, deliberateClears]
    ] as const) {
      holder.store = createTestStore()
      seedStore(holder.store, {})
      listing([{ id: target.id, path: target.path }])
      setRow(target.key, { ...state, executionHostId: LOCAL })
      holder.store.getState().clearWorktreeDeleteState(target.id, LOCAL, options)
      expect(row(target.key) === undefined).toBe(clears)
    }
  })

  it.each([
    ['a live attempt’s row seeded before the batch', liveOwned(31), false],
    ['a newer attempt’s row that finished after the batch premark', finishedOwned(32), true]
  ] as const)(
    'keeps %s when a batch drops its stale target',
    async (_name, owned, afterPremark) => {
      const target = ids('stale')
      holder.store = createTestStore()
      seedStore(holder.store, {})
      listing([{ id: target.id, path: target.path, instanceId: 'current' }])
      if (afterPremark) {
        const unsubscribe = holder.store.subscribe((s) => {
          const current = s.deleteStateByWorktreeId[target.key]
          if (current?.isDeleting && current.attemptId === undefined) {
            unsubscribe()
            setRow(target.key, owned)
          }
        })
      } else {
        setRow(target.key, owned)
      }
      const deleted = await runWorktreeDeletesInParallel([
        {
          id: target.id,
          instanceId: 'replaced',
          displayName: 'x',
          repoId: 'repo1',
          path: target.path,
          hostId: LOCAL
        }
      ])
      expect(deleted).toEqual([])
      expect(row(target.key)).toBe(owned)
    }
  )

  it.each([
    ['auto-dismiss', 'auto', finishedOwned(41), true],
    ['the bare-key dismissal fallback', 'fallback', finishedOwned(42), true],
    ['an explicit close of a finished row', 'close', finishedOwned(43), false],
    ['an explicit close of a live row', 'close', liveOwned(44), true],
    ['a batch close of a finished row', 'batch', finishedOwned(45), false]
  ] as const)('dialog %s', (_name, mode, state, kept) => {
    const target = ids('dialog')
    holder.store = createTestStore()
    seedStore(holder.store, {})
    const key = mode === 'fallback' ? target.id : target.key
    setRow(key, mode === 'fallback' ? { ...state, executionHostId: undefined } : state)
    const closeModal = vi.fn()
    const retained = mode === 'fallback' ? [] : [{ id: target.id, hostId: LOCAL }]
    const { result } = renderHook(() =>
      useDeleteWorktreeDialogDismissal({
        isOpen: true,
        isDeleting: false,
        isSaving: false,
        isBatchDelete: mode === 'batch',
        worktreeId: target.id,
        worktreeCount: mode === 'auto' ? 0 : 1,
        deleteStateTargets: retained,
        clearWorktreeDeleteState: holder.store.getState().clearWorktreeDeleteState,
        closeModal
      })
    )
    if (mode !== 'auto') {
      result.current(false)
    }
    expect(closeModal).toHaveBeenCalled()
    expect(row(key) !== undefined).toBe(kept)
  })
})
