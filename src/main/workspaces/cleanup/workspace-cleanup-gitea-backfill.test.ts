import { existsSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  createGiteaCleanupFixture,
  disposeGiteaCleanupFixtures,
  git
} from './workspace-cleanup-gitea.test-fixture'

afterEach(disposeGiteaCleanupFixtures)

// Real Git creation, scans and removal of 18 checkouts need extra process time on Windows.
it('scans and removes every explicitly selected merged workspace beyond sixteen reviews', async () => {
  const s = await createGiteaCleanupFixture(false)
  const targets = Array.from({ length: 18 }, (_, index) =>
    s.addWorktree(100 + index, `selected-${index}`)
  )
  const workspaces = await s.collectSelected(targets.map((target) => target.id))
  expect(
    workspaces
      .map((workspace) => workspace.input.git.merge?.mergedReview?.number)
      .sort((a, b) => a! - b!)
  ).toEqual([
    100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117
  ])
  const removed = await s.removeSelected(workspaces)
  expect(removed).toHaveLength(18)
  for (const row of removed) {
    expect(row.outcome).toMatchObject({ outcome: 'removed' })
  }
  for (const target of targets) {
    expect(existsSync(target.path)).toBe(false)
  }
  expect(existsSync(s.worktreePath)).toBe(true)
}, 120_000)

it('shares an admitted pass-owned review across worktrees and rejects its stale fallback next pass', async () => {
  const s = await createGiteaCleanupFixture(false)
  const other = s.addWorktree(99, 'same-review')
  const ids = [s.worktreeId, other.id]
  s.respondToReviewOnce()
  const merged = await s.collectSelected(ids)
  expect(merged.map((workspace) => workspace.input.git.merge?.mergedReview?.containsHead)).toEqual([
    true,
    true
  ])
  for (const workspace of merged) {
    expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now)).toEqual({
      action: 'delete',
      reason: 'merged'
    })
  }
  s.failProvider()
  const held = await s.collectSelected(ids)
  expect(held.map((workspace) => workspace.input.git.merge?.mergedReview)).toEqual([
    undefined,
    undefined
  ])
  for (const workspace of held) {
    expect(workspace.input.blockers).toContain('open-pr')
    expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now).action).toBe('keep')
    expect(existsSync(workspace.ref.path)).toBe(true)
  }
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/same-review'])).toBe(s.head)
})
