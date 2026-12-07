import { beforeEach, describe, expect, it } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  deriveGitIdentityDisplayName,
  forgetDetachedHeadAutoDerivedDisplayName
} from './detached-head-display-name'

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

describe('deriveGitIdentityDisplayName', () => {
  beforeEach(() => {
    forgetDetachedHeadAutoDerivedDisplayName('repo-1::/tmp/repo-1')
  })

  it('keeps an automatic title when a non-branch ref only moves HEAD', () => {
    const worktree = makeWorktree({
      branch: 'refs/custom/head',
      displayName: 'Repo',
      displayNameMode: 'automatic'
    })

    expect(deriveGitIdentityDisplayName(worktree, worktree.id, 'refs/custom/head', undefined)).toBe(
      'Repo'
    )
  })

  it('keeps the previous automatic title when HEAD moves onto a non-branch ref', () => {
    const worktree = makeWorktree({
      branch: 'refs/heads/main',
      displayName: 'main',
      displayNameMode: 'automatic'
    })

    expect(
      deriveGitIdentityDisplayName(worktree, worktree.id, 'refs/custom/head', 'refs/custom/head')
    ).toBe('main')
  })

  it('keeps the remembered title across a second non-branch ref', () => {
    const onMain = makeWorktree({ displayName: 'main' })
    expect(
      deriveGitIdentityDisplayName(onMain, onMain.id, 'refs/custom/head', 'refs/custom/head')
    ).toBe('main')

    const onFirstRef = makeWorktree({
      branch: 'refs/custom/head',
      displayName: 'main'
    })
    expect(
      deriveGitIdentityDisplayName(
        onFirstRef,
        onFirstRef.id,
        'refs/custom/other',
        'refs/custom/other'
      )
    ).toBe('main')

    const onSecondRef = makeWorktree({
      branch: 'refs/custom/other',
      displayName: 'main'
    })
    expect(
      deriveGitIdentityDisplayName(
        onSecondRef,
        onSecondRef.id,
        'refs/heads/feature',
        'refs/heads/feature'
      )
    ).toBe('feature')
  })

  it('keeps a legacy remembered title through a detached HEAD onto the next branch', () => {
    const onMain = makeWorktree({ displayName: 'main' })
    expect(
      deriveGitIdentityDisplayName(onMain, onMain.id, 'refs/custom/head', 'refs/custom/head')
    ).toBe('main')

    const onCustomRef = makeWorktree({
      branch: 'refs/custom/head',
      displayName: 'main'
    })
    expect(deriveGitIdentityDisplayName(onCustomRef, onCustomRef.id, '', null)).toBe('main')

    const detached = makeWorktree({
      branch: '',
      displayName: 'main'
    })
    expect(
      deriveGitIdentityDisplayName(
        detached,
        detached.id,
        'refs/heads/feature',
        'refs/heads/feature'
      )
    ).toBe('feature')
  })

  it('does not revive a remembered title after the row was fixed', () => {
    const onMain = makeWorktree({ displayName: 'main' })
    expect(
      deriveGitIdentityDisplayName(onMain, onMain.id, 'refs/custom/head', 'refs/custom/head')
    ).toBe('main')

    const fixed = makeWorktree({
      branch: 'refs/custom/head',
      displayName: 'main',
      displayNameMode: 'fixed'
    })
    expect(
      deriveGitIdentityDisplayName(fixed, fixed.id, 'refs/custom/other', 'refs/custom/other')
    ).toBe('main')

    const unfixed = makeWorktree({
      branch: 'refs/custom/other',
      displayName: 'main'
    })
    expect(
      deriveGitIdentityDisplayName(unfixed, unfixed.id, 'refs/heads/feature', 'refs/heads/feature')
    ).toBe('main')
  })

  it('renames from a non-branch ref onto a later local branch', () => {
    const onMain = makeWorktree({ displayName: 'main' })
    expect(
      deriveGitIdentityDisplayName(onMain, onMain.id, 'refs/custom/head', 'refs/custom/head')
    ).toBe('main')

    const onCustomRef = makeWorktree({
      branch: 'refs/custom/head',
      displayName: 'main'
    })
    expect(
      deriveGitIdentityDisplayName(
        onCustomRef,
        onCustomRef.id,
        'refs/heads/feature',
        'refs/heads/feature'
      )
    ).toBe('feature')
  })

  it('still names a local branch whose short name looks like a ref', () => {
    const worktree = makeWorktree({
      branch: 'refs/heads/main',
      displayName: 'main',
      displayNameMode: 'automatic'
    })

    expect(
      deriveGitIdentityDisplayName(
        worktree,
        worktree.id,
        'refs/heads/refs/custom/head',
        'refs/heads/refs/custom/head'
      )
    ).toBe('refs/custom/head')
  })
})
