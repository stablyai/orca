import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitStageWorktreeScope } from '../../../../../../shared/git/paths/git-stage-worktree-scope'
import { createCreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'

afterEach(() => {
  vi.unstubAllGlobals()
})

function taskReviewSnapshot(didHitLimit = false) {
  let first = true
  return createCreatePrIntentRunSnapshot({
    initialHead: 'old',
    initialEntries: [
      { area: 'staged', status: 'modified', path: 'a', indexOid: 'a1' },
      { area: 'untracked', status: 'untracked', path: 'c' }
    ],
    initialUpstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 },
    operationTarget: { worktreeId: 'wt', worktreePath: '/repo', target: { kind: 'local' } },
    memberProof: { token: 'reviewed', refresh: async () => 'new' },
    runIsCurrent: () => true,
    bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
    token: {
      repoId: 'repo',
      worktreeId: 'wt',
      worktreePath: '/repo',
      branch: 'topic',
      provider: 'github',
      pinnedCopy: null,
      startedAt: 0
    },
    refreshGitStatusForCreatePrIntent: async () => {
      const before = first
      first = false
      return {
        status: {
          didHitLimit,
          head: before ? 'old' : 'new',
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown' as const,
          entries: [
            {
              area: 'staged' as const,
              status: 'modified' as const,
              path: 'a',
              indexOid: before ? 'a1' : 'b2'
            },
            { area: 'untracked' as const, status: 'untracked' as const, path: 'c' }
          ]
        },
        upstreamStatus: { hasUpstream: true, ahead: 0, behind: before ? 1 : 0 }
      }
    }
  })
}

it('rejects a replaced staged blob across a task fast-forward before auto-staging another file', async () => {
  const snapshot = taskReviewSnapshot()
  await expect(snapshot.refreshIntentSnapshot()).resolves.toBe(true)
  await expect(snapshot.refreshIntentSnapshot('fast-forward')).rejects.toThrow(/changed/)
})

it('stages every change when the status listing stops at its limit', async () => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-pr-stage-')))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git('init', '--initial-branch=topic')
    for (const name of ['a', 'b', 'c']) {
      await writeFile(join(repo, name), name)
    }
    const bulkStage = async (args: { filePaths: string[]; scope?: GitStageWorktreeScope }) =>
      args.scope === 'all' ? git('add', '-A') : git('add', '--', ...args.filePaths)
    vi.stubGlobal('window', { api: { git: { bulkStage } } })
    const upstreamStatus = { hasUpstream: false, ahead: 0, behind: 0 }
    const snapshot = createCreatePrIntentRunSnapshot({
      initialHead: null,
      initialEntries: [],
      initialUpstreamStatus: upstreamStatus,
      operationTarget: { worktreeId: 'wt', worktreePath: repo, target: { kind: 'local' } },
      runIsCurrent: () => true,
      bulkOperation: { begin: () => null, finish: () => {}, clearSelection: () => {} },
      token: {
        repoId: 'repo',
        worktreeId: 'wt',
        worktreePath: repo,
        branch: 'topic',
        provider: 'github',
        pinnedCopy: null,
        startedAt: 0
      },
      refreshGitStatusForCreatePrIntent: async () => ({
        status: {
          didHitLimit: true,
          head: undefined,
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown',
          entries: [{ area: 'untracked', status: 'untracked', path: 'a' }]
        },
        upstreamStatus
      })
    })
    await snapshot.refreshIntentSnapshot()

    await expect(snapshot.stageLatestIntentPaths()).resolves.toBe(true)

    expect(git('diff', '--cached', '--name-only')).toBe('a\nb\nc\n')
  } finally {
    await rm(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})
