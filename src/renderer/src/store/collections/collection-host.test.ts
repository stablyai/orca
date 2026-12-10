import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { canCreateInCollections, canJoinCollections, collectionDropWrites } from './collection-host'

const state = {
  settings: { activeRuntimeEnvironmentId: null },
  runtimeEnvironments: [{ id: 'env1' }],
  runtimeEnvironmentCatalogHydrated: true,
  repos: [
    { id: 'local-repo', connectionId: null, executionHostId: 'local' },
    { id: 'legacy-repo', connectionId: null, executionHostId: null },
    { id: 'ssh-repo', connectionId: 'box', executionHostId: 'ssh:box' },
    { id: 'runtime-repo', connectionId: null, executionHostId: 'runtime:env1' },
    { id: 'runtime-legacy', connectionId: null, executionHostId: 'runtime:env1' },
    { id: 'twin-repo', connectionId: null, executionHostId: 'local' },
    { id: 'twin-repo', connectionId: null, executionHostId: 'runtime:env1' },
    { id: 'dup-repo', connectionId: null, executionHostId: 'local' },
    { id: 'dup-repo', connectionId: null, executionHostId: 'runtime:env1' }
  ],
  worktreesByRepo: {
    'local-repo': [{ id: 'local-repo::wt', repoId: 'local-repo', hostId: 'local' }],
    'legacy-repo': [{ id: 'legacy-repo::wt', repoId: 'legacy-repo' }],
    'ssh-repo': [{ id: 'ssh-repo::wt', repoId: 'ssh-repo', hostId: 'ssh:box' }],
    'runtime-repo': [{ id: 'runtime-repo::wt', repoId: 'runtime-repo', hostId: 'runtime:env1' }],
    'runtime-legacy': [{ id: 'runtime-legacy::wt', repoId: 'runtime-legacy' }],
    'twin-repo': [
      { id: 'twin-repo::wt', repoId: 'twin-repo', hostId: 'local' },
      { id: 'twin-repo::wt', repoId: 'twin-repo', hostId: 'runtime:env1' }
    ],
    // The remote copy is indexed first; the local copy has no hostId.
    'dup-repo': [
      { id: 'dup-repo::wt', repoId: 'dup-repo', hostId: 'runtime:env1' },
      { id: 'dup-repo::wt', repoId: 'dup-repo' }
    ]
  }
} satisfies Parameters<typeof canJoinCollections>[0]

describe('canJoinCollections', () => {
  it('admits only worktrees the collections host persists', () => {
    const join = (id: string, hostId?: 'local' | 'ssh:box' | 'runtime:env1') =>
      canJoinCollections(state, 'local', { id, hostId })
    expect(join('local-repo::wt', 'local')).toBe(true)
    // Direct SSH metadata is kept by this app, so it shares the local catalog.
    expect(join('ssh-repo::wt', 'ssh:box')).toBe(true)
    expect(join('legacy-repo::wt')).toBe(true)
    expect(join('runtime-repo::wt', 'runtime:env1')).toBe(false)
    // A hostless row is owned by its repo's host, not assumed local; twins are refused.
    expect(join('runtime-legacy::wt')).toBe(false)
    expect(join('dup-repo::wt')).toBe(false)
    expect(join('twin-repo::wt', 'local')).toBe(true)
    expect(join('twin-repo::wt', 'runtime:env1')).toBe(false)
  })

  it('skips a hostless twin even when the other copy is the active workspace', () => {
    // Why: the resolver lends the active selection's host to a ref that names none.
    const activeTwin = {
      ...state,
      activeWorktreeId: 'dup-repo::wt',
      activeWorkspaceExecutionHostId: 'runtime:env1' as const
    }
    expect(canJoinCollections(activeTwin, 'runtime:env1', { id: 'dup-repo::wt' })).toBe(false)
    expect(
      canJoinCollections(activeTwin, 'runtime:env1', { id: 'dup-repo::wt', hostId: 'runtime:env1' })
    ).toBe(true)
  })

  it('follows a runtime catalog, and hides nothing before the catalog loads', () => {
    const runtimeWorktree = { id: 'runtime-repo::wt', hostId: 'runtime:env1' as const }
    expect(canJoinCollections(state, 'runtime:env1', runtimeWorktree)).toBe(true)
    expect(
      canJoinCollections(state, 'runtime:env1', { id: 'local-repo::wt', hostId: 'local' })
    ).toBe(false)
    expect(canJoinCollections(state, null, runtimeWorktree)).toBe(true)
  })
})

describe('canCreateInCollections', () => {
  it('admits repos whose new worktrees land on the collections host', () => {
    expect(canCreateInCollections('local', state.repos[0])).toBe(true)
    expect(canCreateInCollections('local', state.repos[2])).toBe(true)
    expect(canCreateInCollections('local', state.repos[3])).toBe(false)
    expect(canCreateInCollections('runtime:env1', state.repos[3])).toBe(true)
  })
})

describe('collectionDropWrites', () => {
  it('writes each joinable worktree to its own host and skips the rest', () => {
    const local = makeWorktree({ id: 'local-repo::wt', repoId: 'local-repo', hostId: 'local' })
    const legacy = makeWorktree({
      id: 'legacy-repo::wt',
      repoId: 'legacy-repo',
      collectionIds: ['c-old']
    })
    const member = makeWorktree({ id: 'm::wt', repoId: 'local-repo', collectionIds: ['c-new'] })
    const folder = makeWorktree({ id: folderWorkspaceKey('f1'), repoId: 'folder' })
    const remoteTwin = makeWorktree({
      id: 'twin-repo::wt',
      repoId: 'twin-repo',
      hostId: 'runtime:env1'
    })
    const writes = collectionDropWrites(
      [local, legacy, member, folder, remoteTwin],
      'c-new',
      (row) => row.hostId !== 'runtime:env1'
    )
    expect(writes).toEqual([
      {
        worktreeId: local.id,
        updates: { collectionIds: ['c-new'] },
        hostOption: { executionHostId: 'local' },
        displayName: local.displayName
      },
      // A feature worktree moves; a hostless row is left to the owner resolver.
      {
        worktreeId: legacy.id,
        updates: { collectionIds: ['c-new'] },
        hostOption: undefined,
        displayName: legacy.displayName
      }
    ])
  })
})
