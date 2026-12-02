import { describe, expect, it } from 'vitest'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { caseOnlyMainWorktreeIdentityRenames } from './case-only-main-worktree-identity-migration'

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

  it('only maps one unambiguous case-only change for the same main worktree', () => {
    const previous = worktree('/Projects/Orca')
    const refreshed = worktree('/projects/orca')

    expect(caseOnlyMainWorktreeIdentityRenames([previous], [refreshed], () => true)).toEqual([
      {
        oldWorktreeId: 'repo1::/Projects/Orca',
        newWorktreeId: 'repo1::/projects/orca'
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
        newWorktreeId: 'repo1::/projects/orca'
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
})
