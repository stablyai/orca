import { expect, it } from 'vitest'

import { composeWorktreeId } from '../../../../../../shared/worktree/id'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  resolveAiVaultSessionResumeActions,
  resolveAiVaultSessionResumeState
} from './ai-vault-session-resume'

const original = makeWorktree({
  id: composeWorktreeId('repo-1', '/work/repo'),
  repoId: 'repo-1',
  path: '/work/repo',
  hostId: 'local'
})
const originalWorktreeInfo = {
  status: 'active' as const,
  label: 'original',
  path: original.path,
  worktreeId: original.id
}
// The tie-break may prefer an active workspace whose target later fails validation.
const activeElsewhereId = composeWorktreeId('repo-1', '/work/repo-active')

function resumeArgs(
  overrides: Partial<Parameters<typeof resolveAiVaultSessionResumeState>[0]> = {}
) {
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
    resumeArgs({ ownershipFallbackWorktreeInfo: originalWorktreeInfo })
  )
  expect(state).toEqual({ blocked: false, worktreeId: original.id, usesSessionWorktree: false })
})

it('stays blocked without the fallback owner under the same failure', () => {
  expect(resolveAiVaultSessionResumeState(resumeArgs()).blocked).toBe(true)
})

it('does not resume in an archived owner when no workspace is active', () => {
  const archivedOwner = { ...originalWorktreeInfo, status: 'archived' as const }
  const state = resolveAiVaultSessionResumeState(
    resumeArgs({
      activeWorktreeId: null,
      worktreeInfo: archivedOwner,
      worktrees: [{ ...original, isArchived: true }],
      ownershipFallbackWorktreeInfo: archivedOwner
    })
  )
  expect(state).toEqual({ blocked: true, worktreeId: null, usesSessionWorktree: false })
})

it('offers the original owner in details when WSL cannot resume a native transcript', () => {
  const wslWorktree = makeWorktree({
    id: activeElsewhereId,
    repoId: 'repo-1',
    path: '\\\\wsl.localhost\\Ubuntu\\work\\repo',
    hostId: 'local'
  })
  const actions = resolveAiVaultSessionResumeActions(
    resumeArgs({
      sessionFilePath: 'C:\\Users\\example\\session.jsonl',
      worktrees: [original, wslWorktree],
      ownershipFallbackWorktreeInfo: originalWorktreeInfo
    })
  )
  expect(actions.worktree).toEqual({ worktreeId: original.id, disabled: false })
  expect(actions.newTab).toEqual({ worktreeId: activeElsewhereId, disabled: true })
})

it('never consults the fallback while the tie-broken target itself resumes', () => {
  const activeWorktree = makeWorktree({
    id: activeElsewhereId,
    repoId: 'repo-1',
    path: '/work/repo-active',
    hostId: 'local'
  })
  const args = resumeArgs({
    worktrees: [original, activeWorktree],
    ownershipFallbackWorktreeInfo: originalWorktreeInfo
  })
  expect(resolveAiVaultSessionResumeState(args)).toEqual({
    blocked: false,
    worktreeId: activeElsewhereId,
    usesSessionWorktree: true
  })
  expect(resolveAiVaultSessionResumeActions(args).worktree).toEqual({
    worktreeId: activeElsewhereId,
    disabled: false
  })
})
