import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { WORKSPACE_CLEANUP_SCAN_METHOD } from '../../runtime/rpc/methods/workspaces/workspace-cleanup-scan-method'
import { WorkspaceCleanupGitEvidenceReuse } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import { invalidateHostedReviewBranchCache } from '../../source-control/hosted-review-branch-cache'
import { WorkspaceCleanupProgress } from './workspace-cleanup-progress'
import {
  createGiteaCleanupFixture,
  disposeGiteaCleanupFixtures,
  git
} from './workspace-cleanup-gitea.test-fixture'

afterEach(disposeGiteaCleanupFixtures)

it('offers a Forgejo squash merge through the host scan and runner only while it contains live HEAD', async () => {
  const s = await createGiteaCleanupFixture(false)
  const scan = await WORKSPACE_CLEANUP_SCAN_METHOD.handler(
    { worktreeIds: [s.worktreeId] },
    { runtime: s.runtime }
  )
  expect(
    scan.candidates.find((row) => row.worktreeId === s.worktreeId)?.git.merge?.mergedReview
  ).toEqual({ provider: 'gitea', number: 99, containsHead: true, headOid: s.head })
  const workspace = await s.collect()
  expect(evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now)).toEqual({
    action: 'delete',
    reason: 'merged'
  })
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://other.example/cleanup/example/pulls/99'
      }
    ]
  })
  const relinked = await s.collect()
  expect(relinked.input.blockers).toContain('open-pr')
  expect(relinked.input.git.merge?.mergedReview).toBeUndefined()
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      }
    ]
  })
  expect((await s.collect()).input.git.merge?.mergedReview?.containsHead).toBe(true)
  writeFileSync(join(s.worktreePath, 'late.txt'), 'new local work\n')
  const dirty = await s.collect()
  expect(dirty.input.blockers).toContain('dirty-files')
  git(s.worktreePath, ['add', 'late.txt'])
  git(s.worktreePath, ['commit', '-m', 'after merge'])
  const changed = await s.collect()
  expect(changed.input.git.merge?.mergedReview?.containsHead).toBe(false)
  expect(evaluateWorkspaceCleanup(changed.input, changed.policy, s.now).action).toBe('keep')
  expect(existsSync(s.worktreePath)).toBe(true)
})

it('keeps a bot checkout and its branch when its review is closed without merging', async () => {
  const s = await createGiteaCleanupFixture(true)
  const merged = await s.collect()
  expect(merged.input.reasons).toContain('bot-workspace')
  expect(merged.input.git.merge?.mergedReview?.containsHead).toBe(true)
  s.setPR({ merged: false })
  expect(await s.remove(merged)).toMatchObject({ outcome: 'kept' })
  const closed = await s.collect()
  expect(closed.input.blockers).toContain('open-pr')
  expect(closed.input.git.merge?.closedReview).toBeUndefined()
  expect(evaluateWorkspaceCleanup(closed.input, closed.policy, s.now).action).toBe('keep')
  s.setPR({ state: 'open' })
  expect((await s.collect()).input.blockers).toContain('open-pr')
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})

it('keeps old bot work added after the merged review head', async () => {
  const s = await createGiteaCleanupFixture(true, 8)
  const merged = await s.collect()
  expect(merged.input.git.merge?.mergedReview?.containsHead).toBe(true)
  writeFileSync(join(s.worktreePath, 'later.txt'), 'work after the reviewed head\n')
  git(s.worktreePath, ['add', 'later.txt'])
  git(s.worktreePath, ['commit', '-m', 'later work'])
  const laterHead = git(s.worktreePath, ['rev-parse', 'HEAD'])
  expect(await s.remove(merged)).toMatchObject({ outcome: 'kept' })
  const later = await s.collect()
  expect(later.input.git.merge?.mergedReview?.containsHead).toBe(false)
  expect(later.input.blockers).toContain('open-pr')
  expect(evaluateWorkspaceCleanup(later.input, later.policy, s.now).action).toBe('keep')
  expect(existsSync(join(s.worktreePath, 'later.txt'))).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(laterHead)
})

it('keeps secondary reviews and unavailable provider reads even after a merged result was reused', async () => {
  const s = await createGiteaCleanupFixture(true)
  const reuse = new WorkspaceCleanupGitEvidenceReuse()
  const merged = await s.collect(reuse)
  expect(merged.input.git.merge?.mergedReview?.containsHead).toBe(true)
  expect(merged.input.blockers).not.toContain('open-pr')
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      },
      {
        type: 'pr',
        provider: 'gitea',
        number: 100,
        url: 'https://other.example/cleanup/example/pulls/100'
      }
    ]
  })
  expect((await s.collect(reuse)).input.blockers).toContain('open-pr')
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [
      {
        type: 'pr',
        provider: 'gitea',
        number: 99,
        url: 'https://codeberg.org/cleanup/example/pulls/99'
      }
    ]
  })
  s.failProvider()
  const unavailable = await s.collect(reuse)
  expect(unavailable.input.blockers).toContain('open-pr')
  expect(unavailable.input.git.merge?.mergedReview).toBeUndefined()
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})

it('defers Gitea proof until the existing ref-read budget admits a new provider check', async () => {
  const s = await createGiteaCleanupFixture(false)
  const reuse = new WorkspaceCleanupGitEvidenceReuse()
  const merged = await s.collect(reuse)
  expect(merged.input.git.merge?.mergedReview).toEqual({
    provider: 'gitea',
    number: 99,
    containsHead: true,
    headOid: s.head
  })
  const unchanged = await s.collect(reuse, 0)
  expect(unchanged.input.git.merge?.mergedReview).toBeUndefined()
  expect(unchanged.input.git.checkedAt).toBeNull()
  expect(reuse.hasBacklog()).toBe(true)
  expect(evaluateWorkspaceCleanup(unchanged.input, unchanged.policy, s.now).action).toBe('keep')

  s.failProvider()
  const unavailable = await s.collect(reuse, 0)
  expect(unavailable.input.git.merge?.mergedReview).toBeUndefined()
  expect(unavailable.input.git.checkedAt).toBeNull()
  expect(unavailable.input.blockers).toContain('open-pr')
  expect(reuse.hasBacklog()).toBe(true)
  expect(evaluateWorkspaceCleanup(unavailable.input, unavailable.policy, s.now).action).toBe('keep')
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})

it('restores only review identity and keeps a conflicting identity until a fresh matching confirmation', async () => {
  const s = await createGiteaCleanupFixture(false, 2)
  const file = join(s.root, 'orca-workspace-cleanup-progress.json')
  const progress = new WorkspaceCleanupProgress(s.root, new AbortController().signal)
  const run = async (owner: WorkspaceCleanupProgress) => {
    let workspace: Awaited<ReturnType<typeof s.collect>> | undefined
    await owner.measureRun(async () => {
      workspace = await s.collectUsingPass(await owner.beginPass('hourly', s.now))
      return {}
    })
    return workspace!
  }
  expect((await run(progress)).input.git.merge?.mergedReview?.containsHead).toBe(true)
  await vi.waitFor(() => expect(existsSync(file)).toBe(true))
  const savedEntry = () =>
    JSON.parse(readFileSync(file, 'utf8')).rows.find(
      (row: { id: string }) => row.id === s.worktreeId
    ).entry
  expect(savedEntry().refs.merge.hostedReview).toEqual({
    provider: 'gitea',
    repoId: 'forge',
    repoPath: s.repoPath,
    number: 99,
    url: 'https://codeberg.org/cleanup/example/pulls/99'
  })
  expect(savedEntry().refs.merge.mergedReview).toBeUndefined()
  expect(savedEntry().refs.merge.closedReview).toBeUndefined()
  expect(savedEntry().landed).toBe(false)
  expect(savedEntry().refs.unpushed).toBe('unknown-base')

  s.setPR({ html_url: 'https://other.example/cleanup/example/pulls/99' })
  const conflicting = await run(progress)
  expect(conflicting.input.blockers).toContain('open-pr')
  expect(conflicting.input.git.merge?.mergedReview).toBeUndefined()
  await vi.waitFor(() => expect(savedEntry().refs.merge.hostedReview.identityUnverified).toBe(true))
  expect(savedEntry().refs.merge.hostedReview.state).toBeUndefined()
  expect(savedEntry().refs.merge.hostedReview.headSha).toBeUndefined()

  invalidateHostedReviewBranchCache(s.repoPath, 'local')
  s.failProvider()
  git(s.repoPath, ['merge', '-s', 'ours', '--no-ff', 'feature', '-m', 'land feature ancestry'])
  const restarted = new WorkspaceCleanupProgress(s.root, new AbortController().signal)
  const offline = await run(restarted)
  expect(offline.input.git.merge?.headInDefaultBranch).toBe(true)
  expect(offline.input.git.merge?.hostedReview).toMatchObject({
    url: 'https://codeberg.org/cleanup/example/pulls/99',
    identityUnverified: true
  })
  expect(offline.input.git.merge?.hostedReview?.state).toBeUndefined()
  expect(offline.input.blockers).toContain('open-pr')
  expect(evaluateWorkspaceCleanup(offline.input, offline.policy, s.now).action).toBe('keep')
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)

  s.setPR({ html_url: 'https://codeberg.org/cleanup/example/pulls/99' })
  s.failProvider(false)
  invalidateHostedReviewBranchCache(s.repoPath, 'local')
  const confirmed = await run(restarted)
  expect(confirmed.input.git.merge?.hostedReview?.identityUnverified).toBeUndefined()
  expect(confirmed.input.git.merge?.mergedReview?.containsHead).toBe(true)
  await vi.waitFor(() =>
    expect(savedEntry().refs.merge.hostedReview.identityUnverified).toBeUndefined()
  )
  expect(await s.remove(confirmed)).toMatchObject({ outcome: 'removed' })
  expect(existsSync(s.worktreePath)).toBe(false)
})
