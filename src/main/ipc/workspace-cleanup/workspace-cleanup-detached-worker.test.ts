import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorkspaceCleanupOrchestrationWorkerReasons } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { readWorkspaceCleanupGitEvidence } from './workspace-cleanup-git-evidence'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

// A `--on` worker's checkout lives on the execution host with its HEAD detached; the coordinator's
// branch lives on the coordinating host, so only "a remote already holds HEAD" can prove it safe.

let root: string
let repoPath: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com'
    }
  }).trim()
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-detached-')))
  const origin = join(root, 'origin.git')
  repoPath = join(root, 'repo')
  git(root, 'init', '--bare', '-b', 'main', origin)
  git(root, 'clone', origin, repoPath)
  git(repoPath, 'commit', '--allow-empty', '-m', 'base')
  git(repoPath, 'push', 'origin', 'main')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** A detached checkout one commit past main, optionally published on a branch main never merged. */
function detachedWorkerCheckout(published: boolean): Worktree {
  const path = join(root, published ? 'pushed' : 'local')
  git(repoPath, 'worktree', 'add', '--detach', path, 'main')
  git(path, 'commit', '--allow-empty', '-m', 'work')
  if (published) {
    git(path, 'push', 'origin', 'HEAD:refs/heads/feature')
    git(repoPath, 'fetch', 'origin')
  }
  return {
    id: `repo-1::${path}`,
    repoId: 'repo-1',
    path,
    head: git(path, 'rev-parse', 'HEAD'),
    branch: '',
    isBare: false,
    isMainWorktree: false
  } as unknown as Worktree
}

const repo = (): Repo => ({ id: 'repo-1', path: repoPath, displayName: 'repo' }) as unknown as Repo

async function evidence(worktree: Worktree) {
  const r = repo()
  return readWorkspaceCleanupGitEvidence(
    worktree,
    r,
    { kind: 'local', hostId: 'local' },
    { get: () => undefined } as never,
    createWorkspaceCleanupRepoRefs(r)
  )
}

describe('released worker checkout on no branch', () => {
  it('matches the worker rule once a remote holds its clean HEAD', async () => {
    const result = await evidence(detachedWorkerCheckout(true))
    expect(result.blockers).toEqual([])
    expect(result.merge?.headInDefaultBranch).toBe(false)
    expect(result.detachedHeadOnRemote).toBe(true)
    expect(
      getWorkspaceCleanupOrchestrationWorkerReasons(true, result.merge, result.detachedHeadOnRemote)
    ).toEqual(['orchestration-worker'])
    // Only a released worker's checkout: the proof is not a general merge.
    expect(
      getWorkspaceCleanupOrchestrationWorkerReasons(
        false,
        result.merge,
        result.detachedHeadOnRemote
      )
    ).toEqual([])
  })

  it('keeps a checkout whose HEAD no remote holds', async () => {
    const result = await evidence(detachedWorkerCheckout(false))
    expect(result.blockers).toContain('unpushed-commits')
    expect(result.detachedHeadOnRemote).toBeUndefined()
    expect(
      getWorkspaceCleanupOrchestrationWorkerReasons(true, result.merge, result.detachedHeadOnRemote)
    ).toEqual([])
  })
})
