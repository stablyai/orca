import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { applyDetectedWorktreeUpdates } from '../listing/detected-worktree-meta'
import { applyWorktreeUpdates } from './worktree-meta-update-application'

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

describe('applyWorktreeUpdates & applyDetectedWorktreeUpdates', () => {
  it('preserves worktreesByRepo reference identity on a no-op metadata update', () => {
    const wt = makeWorktree()
    const worktreesByRepo: Record<string, Worktree[]> = { 'repo-1': [wt] }

    const next = applyWorktreeUpdates(worktreesByRepo, wt.id, {
      displayName: 'main',
      isUnread: false,
      lastActivityAt: 1000
    })

    expect(next).toBe(worktreesByRepo)
    expect(next['repo-1']).toBe(worktreesByRepo['repo-1'])
  })

  it('clones and updates the matching worktree when a field or displayNameIsPinned changes', () => {
    const wt = makeWorktree({ displayName: 'custom', displayNameMode: 'fixed' })
    const worktreesByRepo: Record<string, Worktree[]> = { 'repo-1': [wt] }

    const next = applyWorktreeUpdates(worktreesByRepo, wt.id, {
      displayNameIsPinned: false
    })

    expect(next).not.toBe(worktreesByRepo)
    expect(next['repo-1']?.[0]?.displayName).toBe('main')
    expect(next['repo-1']?.[0]?.displayNameMode).toBe('automatic')
  })

  it('preserves detectedWorktreesByRepo identity on no-op update and updates on real change', () => {
    const wt = {
      ...makeWorktree(),
      ownership: 'orca-managed' as const,
      selectedCheckout: false,
      visible: true
    }
    const detected = {
      'repo-1': {
        repoId: 'repo-1',
        authoritative: true,
        source: 'git' as const,
        worktrees: [wt]
      }
    }

    expect(
      applyDetectedWorktreeUpdates(detected, wt.id, { displayName: 'main', isUnread: false })
    ).toBe(detected)

    const updated = applyDetectedWorktreeUpdates(detected, wt.id, { isUnread: true })
    expect(updated).not.toBe(detected)
    expect(updated['repo-1']?.worktrees[0]?.isUnread).toBe(true)
  })

  it('preserves identity on no-op displayNameIsPinned updates for both collection callers', () => {
    const wt = makeWorktree({ displayName: 'custom', displayNameMode: 'fixed' })
    const worktreesByRepo: Record<string, Worktree[]> = { 'repo-1': [wt] }
    const detected = {
      'repo-1': {
        repoId: 'repo-1',
        authoritative: true,
        source: 'git' as const,
        worktrees: [
          {
            ...wt,
            ownership: 'orca-managed' as const,
            selectedCheckout: false,
            visible: true
          }
        ]
      }
    }

    expect(applyWorktreeUpdates(worktreesByRepo, wt.id, { displayNameIsPinned: true })).toBe(
      worktreesByRepo
    )
    expect(applyDetectedWorktreeUpdates(detected, wt.id, { displayNameIsPinned: true })).toBe(
      detected
    )
  })
})
