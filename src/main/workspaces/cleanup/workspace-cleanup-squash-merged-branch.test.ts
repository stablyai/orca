import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

installRealWorkerThreadChildProcesses()

afterEach(disposeCleanupScenarios)

describe('workspace cleanup squash-merged branch deletion', () => {
  it('deletes the local branch of a squash-merged PR when HEAD still matches the merged PR', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'bot/squash-merged',
      pr: makePR({ state: 'merged' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toEqual({
      branchName: 'bot/squash-merged',
      headOid: prHead
    })
    expect(outcome).toEqual({ outcome: 'removed', reason: 'bot-workspace' })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['branch', '--list', 'bot/squash-merged'])).toBe('')
  })

  it('preserves the checkout and branch if a new commit lands between recheck and removal', async () => {
    let lateHead = ''
    const { repo, worktreePath, outcome } = await runCleanupScenario({
      branch: 'bot/late-commit',
      pr: makePR({ state: 'merged' }),
      beforeRemove: ({ worktreePath: wtPath }) => {
        writeFileSync(join(wtPath, 'late.txt'), 'late work\n')
        git(wtPath, ['add', 'late.txt'])
        git(wtPath, ['commit', '-m', 'late local commit'])
        lateHead = git(wtPath, ['rev-parse', 'HEAD'])
      }
    })

    expect(outcome).toMatchObject({
      outcome: 'failed',
      error: 'Checkout HEAD changed after merged-review verification; the workspace was kept.'
    })
    expect(existsSync(worktreePath)).toBe(true)
    expect(git(worktreePath, ['rev-parse', 'HEAD'])).toBe(lateHead)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/bot/late-commit'])).toBe(lateHead)
  })

  it('preserves the local branch for a closed unmerged PR without passing verifiedMergedBranch', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'bot/closed-pr',
      pr: makePR({ state: 'closed' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toBeUndefined()
    expect(outcome).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'bot/closed-pr'
    })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/bot/closed-pr'])).toBe(prHead)
  })

  it('refuses verifiedMergedBranch when the branch matches repo.worktreeBaseRef', async () => {
    const { repo, worktreePath, prHead, capturedOptions, outcome } = await runCleanupScenario({
      branch: 'develop',
      worktreeBaseRef: 'develop',
      pr: makePR({ state: 'merged' })
    })

    expect(capturedOptions?.verifiedMergedBranch).toBeUndefined()
    expect(outcome).toEqual({
      outcome: 'removed',
      reason: 'bot-workspace',
      branchKept: 'develop'
    })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['rev-parse', '--verify', 'refs/heads/develop'])).toBe(prHead)
  })
})
