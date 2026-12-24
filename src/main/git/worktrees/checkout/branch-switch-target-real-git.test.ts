import { execFileSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { resolveBranchSwitchTarget } from './branch-switch-target'

installRealWorkerThreadChildProcesses()

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', input: '' }).trim()
}

describe('resolveBranchSwitchTarget against real Git', () => {
  let scratchDir = ''
  let repoPath = ''

  beforeEach(async () => {
    scratchDir = await mkdtemp(join(tmpdir(), 'orca-branch-switch-target-'))
    const originPath = join(scratchDir, 'origin.git')
    repoPath = join(scratchDir, 'repo')
    git(scratchDir, 'init', '--quiet', '--bare', originPath)
    git(originPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    const tree = git(originPath, 'mktree')
    const base = git(
      originPath,
      '-c',
      'user.name=Orca Test',
      '-c',
      'user.email=orca@example.test',
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      tree,
      '-m',
      'base'
    )
    git(originPath, 'update-ref', 'refs/heads/main', base)
    git(scratchDir, 'clone', '--quiet', originPath, repoPath)
    git(repoPath, 'branch', '--quiet', '--track', 'feature/a', 'origin/main')
  })

  afterEach(async () => {
    await removeTree(scratchDir)
  })

  it('prefers the tracker with the remote branch name', async () => {
    // Why: feature/a sorts before main in Git's ref listing.
    await expect(
      resolveBranchSwitchTarget(repoPath, { kind: 'remote', name: 'origin/main' }, {})
    ).resolves.toEqual({ branch: 'main' })
  })

  it.each(['@', 'feat　space', 'a b'])('switches to the valid Git branch %j', async (name) => {
    git(repoPath, 'branch', '--quiet', name)
    await expect(resolveBranchSwitchTarget(repoPath, { kind: 'local', name }, {})).resolves.toEqual(
      { branch: name }
    )
  })

  it('creates a new branch named @', async () => {
    await expect(
      resolveBranchSwitchTarget(repoPath, { kind: 'new', name: '@' }, {})
    ).resolves.toEqual({ branch: '@', creation: { kind: 'new' } })
  })
})
