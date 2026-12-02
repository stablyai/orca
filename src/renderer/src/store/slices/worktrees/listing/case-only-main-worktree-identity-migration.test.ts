import { describe, expect, it } from 'vitest'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { caseOnlyMainWorktreeIdentityRenames } from './case-only-main-worktree-identity-migration'
import { preserveConcurrentDisplayName } from './worktree-listing-concurrent-preservation'
import type { FencedWorktreeMergeArgs } from './worktree-slice-types'

const repoId = TEST_REPO.id

function worktree(path: string, isMainWorktree = true): DetectedWorktree {
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: 'head-1',
    branch: 'main',
    isBare: false,
    isMainWorktree,
    displayName: path,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

describe('case-only main worktree identity migration', () => {
  it('preserves terminal tabs through the first authoritative scan after a case-only path change', () => {
    const previous = worktree('/Projects/Orca')
    const refreshed = worktree('/projects/orca')
    const terminalTab: TerminalTab = {
      id: 'terminal-tab',
      ptyId: 'pty-1',
      worktreeId: previous.id,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    const store = createTestStore()
    seedStore(store, {
      worktreesByRepo: { [repoId]: [previous] },
      tabsByWorktree: { [previous.id]: [terminalTab] },
      activeWorktreeId: previous.id,
      ptyIdsByTabId: { [terminalTab.id]: ['pty-1'] }
    })

    const outcome = mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [previous],
      refresh: {
        status: 'admitted',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        result: {
          repoId,
          authoritative: true,
          source: 'git',
          worktrees: [refreshed]
        }
      }
    })

    expect(outcome).toBe('applied')
    expect(store.getState().worktreesByRepo[repoId]?.map((row) => row.id)).toEqual([
      'repo1::/projects/orca'
    ])
    expect(store.getState().tabsByWorktree).toEqual({
      'repo1::/projects/orca': [{ ...terminalTab, worktreeId: 'repo1::/projects/orca' }]
    })
    expect(store.getState().activeWorktreeId).toBe('repo1::/projects/orca')
    expect(store.getState().ptyIdsByTabId).toEqual({ 'terminal-tab': ['pty-1'] })
  })

  it('maps a stale request snapshot after another concurrent listing already migrated the identity', () => {
    const requestStarted: Worktree = {
      ...worktree('/Projects/Orca'),
      hostId: LOCAL_EXECUTION_HOST_ID,
      branch: 'main',
      displayName: 'Orca',
      head: 'head-1',
      manualOrder: 1
    }
    const refreshed = {
      ...worktree('/projects/orca'),
      branch: 'main',
      displayName: 'Orca',
      head: 'head-1',
      manualOrder: 1
    }
    const args: FencedWorktreeMergeArgs = {
      repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [requestStarted],
      refresh: {
        status: 'admitted' as const,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        result: {
          repoId,
          authoritative: true,
          source: 'git' as const,
          worktrees: [refreshed]
        }
      }
    }
    const store = createTestStore()
    seedStore(store, { worktreesByRepo: { [repoId]: [requestStarted] } })

    expect(mergeFetchedWorktrees(store.setState, store.getState, args)).toBe('applied')

    const migrated = store.getState().worktreesByRepo[repoId] ?? []
    store.setState({
      worktreesByRepo: {
        [repoId]: migrated.map((row) =>
          row.id === refreshed.id
            ? {
                ...row,
                branch: 'feature',
                displayName: 'Pinned after first merge',
                head: 'head-2',
                manualOrder: 7
              }
            : row
        )
      }
    })

    expect(mergeFetchedWorktrees(store.setState, store.getState, args)).toBe('applied')
    expect(store.getState().worktreesByRepo[repoId]?.[0]).toMatchObject({
      id: refreshed.id,
      path: refreshed.path,
      branch: 'feature',
      displayName: 'Pinned after first merge',
      head: 'head-2',
      manualOrder: 7
    })
  })

  it('keeps a fixed display name while its pending write still uses the old identity', () => {
    const previous = { ...worktree('/Projects/Orca'), displayName: 'Pinned' }
    const current = { ...worktree('/projects/orca'), displayName: 'Pinned' }
    const incoming = { ...worktree('/projects/orca'), displayName: 'Orca' }
    const mappedRequestStarted = { ...previous, id: current.id, path: current.path }
    const preserved = preserveConcurrentDisplayName(
      [incoming],
      [mappedRequestStarted],
      [current],
      () => true,
      [{ oldWorktreeId: previous.id, newWorktreeId: current.id }],
      (worktreeId) => worktreeId === previous.id
    )

    expect(preserved[0]?.displayName).toBe('Pinned')
  })

  it('preserves edits made after a listing started and keeps a same-id host twin on its own identity', () => {
    const requestStartedLocal: Worktree = {
      ...worktree('/Projects/Orca'),
      hostId: LOCAL_EXECUTION_HOST_ID,
      branch: 'main',
      displayName: 'Orca',
      head: 'head-1',
      linkedPR: 42,
      manualOrder: 1
    }
    const requestStartedSsh: Worktree = {
      ...worktree('/Projects/Orca'),
      hostId: toSshExecutionHostId('box'),
      branch: 'ssh-main',
      displayName: 'SSH Orca',
      head: 'ssh-head-1',
      linkedPR: 43,
      manualOrder: 2
    }
    const currentLocal: Worktree = {
      ...requestStartedLocal,
      branch: 'feature',
      displayName: 'Pinned locally',
      head: 'head-2',
      manualOrder: 7
    }
    const currentSsh: Worktree = {
      ...requestStartedSsh,
      branch: 'ssh-feature',
      displayName: 'Pinned on SSH',
      head: 'ssh-head-2',
      manualOrder: 9
    }
    const refreshedLocal = {
      ...worktree('/projects/orca'),
      branch: 'main',
      displayName: 'Orca',
      head: 'head-1',
      linkedPR: 42,
      manualOrder: 1
    }
    const store = createTestStore()
    seedStore(store, { worktreesByRepo: { [repoId]: [currentLocal, currentSsh] } })

    const outcome = mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [requestStartedLocal, requestStartedSsh],
      refresh: {
        status: 'admitted',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        result: {
          repoId,
          authoritative: true,
          source: 'git',
          worktrees: [refreshedLocal]
        }
      }
    })

    expect(outcome).toBe('applied')
    const merged = store.getState().worktreesByRepo[repoId]
    expect(merged).toHaveLength(2)
    expect(merged?.[0]).toMatchObject({
      id: 'repo1::/projects/orca',
      path: '/projects/orca',
      branch: 'feature',
      displayName: 'Pinned locally',
      head: 'head-2',
      linkedPR: 42,
      manualOrder: 7
    })
    expect(merged?.[1]).toEqual(currentSsh)
  })

  it('only maps one unambiguous case-only change for the same main worktree', () => {
    const previous = worktree('/Projects/Orca')
    const refreshed = worktree('/projects/orca')

    expect(caseOnlyMainWorktreeIdentityRenames([previous], [refreshed], () => true)).toEqual([
      {
        oldWorktreeId: 'repo1::/Projects/Orca',
        newWorktreeId: 'repo1::/projects/orca',
        newPath: '/projects/orca'
      }
    ])
    expect(
      caseOnlyMainWorktreeIdentityRenames(
        [previous, worktree('/Projects/Orca/feature', false)],
        [refreshed, worktree('/projects/orca/feature', false)],
        () => true
      )
    ).toEqual([
      {
        oldWorktreeId: 'repo1::/Projects/Orca',
        newWorktreeId: 'repo1::/projects/orca',
        newPath: '/projects/orca'
      }
    ])
    expect(
      caseOnlyMainWorktreeIdentityRenames(
        [previous, worktree('/PROJECTS/ORCA')],
        [refreshed],
        () => true
      )
    ).toEqual([])
    expect(
      caseOnlyMainWorktreeIdentityRenames(
        [previous],
        [worktree('/Projects/Orca-renamed')],
        () => true
      )
    ).toEqual([])
  })

  it('does not use a same-path row from another host as the rename target', () => {
    const requestStartedLocal: Worktree = {
      ...worktree('/Projects/Orca'),
      hostId: LOCAL_EXECUTION_HOST_ID
    }
    const refreshedSsh: Worktree = {
      ...worktree('/projects/orca'),
      hostId: toSshExecutionHostId('box')
    }

    expect(
      caseOnlyMainWorktreeIdentityRenames(
        [requestStartedLocal],
        [refreshedSsh],
        (row) => row.hostId === LOCAL_EXECUTION_HOST_ID
      )
    ).toEqual([])
  })

  it('applies an authoritative listing when the repository has no worktree bucket yet', () => {
    const refreshed = worktree('/repo1')
    const store = createTestStore()
    seedStore(store, { worktreesByRepo: {} })

    const outcome = mergeFetchedWorktrees(store.setState, store.getState, {
      repoId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      ownerWasMissingAtStart: false,
      requestStartedWorktrees: [],
      refresh: {
        status: 'admitted',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        result: {
          repoId,
          authoritative: true,
          source: 'git',
          worktrees: [refreshed]
        }
      }
    })

    expect(outcome).toBe('applied')
    expect(store.getState().worktreesByRepo[repoId]?.map((row) => row.id)).toEqual([refreshed.id])
  })
})
