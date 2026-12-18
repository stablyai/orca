import { expect, it } from 'vitest'

import { composeWorktreeId } from '../../../../../../shared/worktree/id'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveAiVaultSessionResumeState } from './ai-vault-session-resume'

const original = makeWorktree({
  id: composeWorktreeId('repo-1', '/work/repo'),
  repoId: 'repo-1',
  path: '/work/repo',
  hostId: 'local'
})
// The tie-break may prefer an active workspace whose target later fails validation.
const activeElsewhereId = composeWorktreeId('repo-1', '/work/repo-active')

function resumeArgs(overrides: Record<string, unknown> = {}) {
  return {
    sessionFilePath: null,
    worktreeInfo: {
      status: 'current' as const,
      label: 'active',
      path: '/work/repo',
      worktreeId: activeElsewhereId
    },
    activeWorktreeId: activeElsewhereId,
    worktrees: [original],
    repos: [],
    ...overrides
  }
}

it('falls back to the pre-tie-break owner when the tie-broken target fails validation', () => {
  const state = resolveAiVaultSessionResumeState(
    resumeArgs({ ownershipFallbackWorktreeId: original.id })
  )
  expect(state).toEqual({ blocked: false, worktreeId: original.id, usesSessionWorktree: false })
})

it('stays blocked without the fallback owner under the same failure', () => {
  expect(resolveAiVaultSessionResumeState(resumeArgs()).blocked).toBe(true)
})

it('never consults the fallback while the tie-broken target itself resumes', () => {
  const activeWorktree = makeWorktree({
    id: activeElsewhereId,
    repoId: 'repo-1',
    path: '/work/repo-active',
    hostId: 'local'
  })
  const state = resolveAiVaultSessionResumeState(
    resumeArgs({
      worktrees: [original, activeWorktree],
      ownershipFallbackWorktreeId: original.id
    })
  )
  expect(state).toEqual({
    blocked: false,
    worktreeId: activeElsewhereId,
    usesSessionWorktree: true
  })
})
