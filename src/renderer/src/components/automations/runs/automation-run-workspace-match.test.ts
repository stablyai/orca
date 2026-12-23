import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { automationRunWorkspaceCandidates } from './automation-run-workspace-match'

it('keeps every candidate for a historical Windows ID, counting a repeated alias only once per row', () => {
  const old = 'repo-1::C:\\Users\\dev\\task'
  const current = 'repo-1::C:/Users/dev/task'
  const rekeyed = makeWorktree({
    repoId: 'repo-1',
    id: current,
    priorWorktreeIds: [old, old, current]
  })
  const other = makeWorktree({ repoId: 'repo-1', id: old, hostId: 'ssh:studio' })
  const catalog = {
    worktreesByRepo: { 'repo-1': [rekeyed, other] },
    folderWorkspaces: [],
    repos: [],
    projectGroups: []
  }
  expect(automationRunWorkspaceCandidates(catalog, old)).toEqual([rekeyed, other])
  expect(automationRunWorkspaceCandidates(catalog, current)).toEqual([rekeyed])
  expect(automationRunWorkspaceCandidates(catalog, 'repo-1::D:/Users/dev/task')).toEqual([])
  expect(automationRunWorkspaceCandidates(catalog, null)).toEqual([])
})
