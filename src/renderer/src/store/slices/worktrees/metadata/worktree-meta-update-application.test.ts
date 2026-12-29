import { describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { applyDetectedWorktreeUpdateBatch } from '../listing/detected-worktree-meta'
import { preserveConcurrentCardEdits } from '../listing/worktree-concurrent-field-preservation'
import { applyWorktreeUpdateBatch } from './worktree-meta-update-application'
import { relocateWorktreeStatus } from './worktree-meta-persist'

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/tmp/repo-1',
    repoId: 'repo-1',
    path: '/tmp/repo-1',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    ...overrides
  }
}

it('refuses an older relocation receipt but preserves a newer reassignment to the same status', async () => {
  const source = makeWorktree({ workspaceStatus: 'qa', workspaceStatusRevision: 1 })
  let revision = 0
  const updateMeta = async () => ({ ...source, workspaceStatusRevision: revision })
  vi.stubGlobal('window', { api: { worktrees: { updateMeta } } })
  try {
    const move = () => relocateWorktreeStatus({ kind: 'local' }, source, 'local', 'completed')
    await expect(move()).rejects.toThrow()
    revision = 3
    expect(await move()).toMatchObject({ workspaceStatus: 'qa', workspaceStatusRevision: 3 })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('adopts the owner revision after another window writes and ignores an older acknowledgement', async () => {
  const store = createTestStore()
  const row = makeWorktree({
    id: 'repo1::/tmp/wt',
    repoId: 'repo1',
    hostId: 'local',
    instanceId: 'one',
    workspaceStatus: 'todo'
  })
  seedStore(store, { worktreesByRepo: { repo1: [row] } })
  const first = Promise.withResolvers<Worktree>()
  const completed = { ...row, workspaceStatus: 'completed', workspaceStatusRevision: 1 }
  const latest = { ...row, workspaceStatus: 'qa', workspaceStatusRevision: 2 }
  const updateMeta = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(latest)
  vi.stubGlobal('window', { api: { worktrees: { updateMeta } } })
  try {
    const assign = (workspaceStatus: string) =>
      store.getState().updateWorktreeMeta(row.id, { workspaceStatus }, { executionHostId: 'local' })
    const saving = assign('completed')
    const current = () => store.getState().getKnownWorktreeById(row.id, 'local')
    expect(current()?.workspaceStatus).toBe('todo')
    expect((await assign('qa')).ok).toBe(true)
    expect(current()).toMatchObject({ workspaceStatus: 'qa', workspaceStatusRevision: 2 })
    first.resolve(completed)
    await saving
    expect(current()).toMatchObject({ workspaceStatus: 'qa', workspaceStatusRevision: 2 })
    const refresh = (incoming: Worktree) =>
      preserveConcurrentCardEdits(
        [incoming],
        [row],
        store.getState().worktreesByRepo.repo1,
        () => true
      )[0]
    expect(refresh({ ...completed, comment: 'new' })).toMatchObject({
      workspaceStatus: 'qa',
      workspaceStatusRevision: 2,
      comment: 'new'
    })
    expect(refresh({ ...row, instanceId: 'replacement' })?.workspaceStatus).toBe('todo')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps a later reorder back to the original rank when a drop is acknowledged', async () => {
  const store = createTestStore()
  const row = makeWorktree({
    id: 'repo1::/tmp/wt',
    repoId: 'repo1',
    hostId: 'local',
    workspaceStatus: 'todo',
    manualOrder: 200
  })
  seedStore(store, { worktreesByRepo: { repo1: [row] } })
  const drop = Promise.withResolvers<Worktree>()
  const updateMeta = vi.fn().mockReturnValueOnce(drop.promise).mockResolvedValueOnce(row)
  vi.stubGlobal('window', { api: { worktrees: { updateMeta } } })
  try {
    const { updateWorktreeMeta, updateWorktreesMeta, getKnownWorktreeById } = store.getState()
    const changes = { workspaceStatus: 'completed', manualOrder: 100 }
    const target = { worktreeId: row.id, executionHostId: 'local' } as const
    const saving = updateWorktreeMeta(row.id, changes, target)
    await updateWorktreesMeta([{ ...target, updates: { manualOrder: 200 } }])
    expect(getKnownWorktreeById(row.id, 'local')?.workspaceStatus).toBe('todo')
    drop.resolve({ ...row, ...changes, workspaceStatusRevision: 1 })
    await saving
    expect(getKnownWorktreeById(row.id, 'local')).toMatchObject({
      workspaceStatus: 'completed',
      workspaceStatusRevision: 1,
      manualOrder: 200
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('applyWorktreeUpdates & applyDetectedWorktreeUpdates', () => {
  it('applies a batch in order, to the matching host copy only, and keeps untouched repos', () => {
    const local = makeWorktree({ manualOrder: 1 })
    const twin = makeWorktree({ manualOrder: 1, hostId: 'ssh:build' })
    const other = makeWorktree({ id: 'repo-2::/tmp/repo-2', repoId: 'repo-2' })
    const rows: Record<string, Worktree[]> = { 'repo-1': [local, twin], 'repo-2': [other] }
    const extra = { ownership: 'orca-managed' as const, selectedCheckout: false, visible: true }
    const detected = Object.fromEntries(
      Object.entries(rows).map(([repoId, worktrees]) => [
        repoId,
        {
          repoId,
          authoritative: true,
          source: 'git' as const,
          worktrees: worktrees.map((worktree) => ({ ...worktree, ...extra }))
        }
      ])
    )
    const batch = [
      { worktreeId: local.id, updates: { manualOrder: 5 }, executionHostId: 'local' as const },
      { worktreeId: local.id, updates: { manualOrder: 7 }, executionHostId: 'local' as const },
      { worktreeId: 'repo-3::/gone', updates: { manualOrder: 9 } }
    ]

    const nextRows = applyWorktreeUpdateBatch(rows, batch)
    const nextDetected = applyDetectedWorktreeUpdateBatch(detected, batch)

    expect(nextRows['repo-1']?.map((worktree) => worktree.manualOrder)).toEqual([7, 1])
    expect(nextRows['repo-2']).toBe(rows['repo-2'])
    expect(nextDetected['repo-1']?.worktrees.map((row) => row.manualOrder)).toEqual([7, 1])
    expect(nextDetected['repo-2']).toBe(detected['repo-2'])
  })
})
