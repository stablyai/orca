import { execFileSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BranchSwitchTarget } from '../../../../shared/git/branch-switch-target'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { getStatus } from '../../source-control/status/status-read'
import { switchBranchGuarded } from './branch-switch'
import { resolveBranchSwitchTarget } from './branch-switch-target'
import { checkoutBranch } from './checkout'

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

  function switchTo(target: BranchSwitchTarget) {
    return switchBranchGuarded(
      repoPath,
      target,
      {},
      {
        getStatus: () => getStatus(repoPath, { includeLineStats: false }),
        checkout: (branch, creation) => checkoutBranch(repoPath, branch, {}, creation),
        getAgentBlocker: async () => null
      }
    )
  }

  function readHeadRef(): string {
    return execFileSync('git', ['symbolic-ref', 'HEAD'], { cwd: repoPath, encoding: 'utf8' })
  }

  it.each(['feat\u3000space', 'feat\u00a0space'])('switches to the branch %j', async (name) => {
    git(repoPath, 'branch', '--quiet', '--no-track', name)

    await expect(switchTo({ kind: 'local', name })).resolves.toMatchObject({ branch: name })
    expect(readHeadRef()).toBe(`refs/heads/${name}\n`)
  })

  it.each<{ target: BranchSwitchTarget; ref: string }>([
    // Why: git checkout reads @ as HEAD.
    { target: { kind: 'local', name: '@' }, ref: 'refs/heads/@' },
    // Why: Orca's current-branch readers trim, so these would be read as the branch feat.
    { target: { kind: 'local', name: 'feat\u3000' }, ref: 'refs/heads/feat\u3000' },
    { target: { kind: 'local', name: '\u3000feat' }, ref: 'refs/heads/\u3000feat' },
    {
      target: { kind: 'remote', name: 'origin/\u3000feat' },
      ref: 'refs/remotes/origin/\u3000feat'
    }
  ])('refuses to switch to $ref', async ({ target, ref }) => {
    git(repoPath, 'update-ref', ref, 'HEAD')

    await expect(switchTo(target)).rejects.toThrow(
      'This branch name is invalid. Choose a different name.'
    )
    expect(readHeadRef()).toBe('refs/heads/main\n')
  })
})
