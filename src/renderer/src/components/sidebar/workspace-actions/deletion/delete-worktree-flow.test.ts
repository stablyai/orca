import { describe, expect, it } from 'vitest'
import { resolveWorktreeDeleteConfirmation } from './delete-worktree-flow'

describe('resolveWorktreeDeleteConfirmation', () => {
  const baseArgs = {
    forceConfirm: false,
    hasLineageChildren: false,
    skipDeleteWorktreeConfirm: true,
    hasUnsavedFiles: false
  }

  it('requires confirmation for an unprovenanced linked Git worktree', () => {
    expect(
      resolveWorktreeDeleteConfirmation({
        ...baseArgs,
        target: { isMainWorktree: false },
        repo: { kind: 'git' }
      })
    ).toEqual({ skipConfirm: false, allowSkipConfirm: false })
  })

  it('fails closed when repo ownership is unresolved without provenance', () => {
    expect(
      resolveWorktreeDeleteConfirmation({
        ...baseArgs,
        target: { isMainWorktree: false },
        repo: null
      })
    ).toEqual({ skipConfirm: false, allowSkipConfirm: false })
  })

  it('allows skip-confirm for an Orca-created linked Git worktree', () => {
    expect(
      resolveWorktreeDeleteConfirmation({
        ...baseArgs,
        target: { isMainWorktree: false, createdAt: 1700000000000, createdWithAgent: 'claude' },
        repo: { kind: 'git' }
      })
    ).toEqual({ skipConfirm: true, allowSkipConfirm: true })
  })

  it('allows skip-confirm for a Folder Workspace without Orca creation metadata', () => {
    expect(
      resolveWorktreeDeleteConfirmation({
        ...baseArgs,
        target: { isMainWorktree: false },
        repo: { kind: 'folder' }
      })
    ).toEqual({ skipConfirm: true, allowSkipConfirm: true })
  })
})
