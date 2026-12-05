import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { readDefaultBaseRefViaExec } from '../../../shared/git/refs/git-default-base-ref'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readDefaultBaseRefWithLocalGit } from '../../git/refs/resolution/repo-default-base-ref'
import { resolveWorktreeCreateBase } from './worktree-create-base'

const timedOutLookup = () =>
  readDefaultBaseRefViaExec(async () => {
    throw new GitCommandTimeoutError(15_000)
  })
const isBaseUsable = async (ref: string) => ref === 'custom'

const tempDirs: string[] = []
afterEach(async () => {
  await removeTempDirs(tempDirs.splice(0))
})

async function localRepo() {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-local-base-'))
  tempDirs.push(cwd)
  const git = (...argv: string[]) => gitExecFileAsync(argv, { cwd })
  await git('init', '--quiet')
  await git('symbolic-ref', 'HEAD', 'refs/heads/team/trunk')
  await git('config', 'init.defaultBranch', 'missing')
  const resolveBase = () =>
    resolveWorktreeCreateBase({
      resolveDefaultBaseRef: () =>
        readDefaultBaseRefWithLocalGit({ cwd, allowLocalBranchFallback: true }),
      isBaseUsable
    })
  const commit = () =>
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/no-hooks',
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      'base'
    )
  return { cwd, git, commit, resolveBase }
}

describe('resolveWorktreeCreateBase default-base lookup', () => {
  it('reports a failed lookup instead of resolving as no default base', async () => {
    await expect(
      resolveWorktreeCreateBase({ resolveDefaultBaseRef: timedOutLookup, isBaseUsable })
    ).rejects.toThrow('Could not look up the default base branch')
    await expect(
      resolveWorktreeCreateBase({
        repoWorktreeBaseRef: 'custom',
        resolveDefaultBaseRef: timedOutLookup,
        isBaseUsable
      })
    ).resolves.toBe('custom')
    await expect(
      resolveWorktreeCreateBase({
        resolveDefaultBaseRef: timedOutLookup,
        isBaseUsable,
        explicitBaseHint: 'pass an explicit --base-branch'
      })
    ).rejects.toThrow('Try again, or pass an explicit --base-branch.')
  })

  it('resolves null when the lookup succeeds but finds no default base', async () => {
    await expect(
      resolveWorktreeCreateBase({
        resolveDefaultBaseRef: () => readDefaultBaseRefViaExec(async () => ({ stdout: '' })),
        isBaseUsable
      })
    ).resolves.toBeNull()
  })

  it('uses the configured branch or the checked-out branch as a worktree base in a repo without remotes', async () => {
    const { cwd, git, commit, resolveBase } = await localRepo()
    await commit()
    await git('branch', 'missing/child')
    await git('tag', 'missing')
    await expect(resolveBase()).resolves.toBe('refs/heads/team/trunk')
    await expect(readDefaultBaseRefWithLocalGit({ cwd })).resolves.toBeNull()

    await git('branch', 'release')
    await git('config', 'init.defaultBranch', 'release')
    await expect(resolveBase()).resolves.toBe('refs/heads/release')

    await git('remote', 'add', 'upstream', '.')
    await expect(resolveBase()).resolves.toBeNull()
  })

  it('has no checked-out base before the first commit or when HEAD is detached', async () => {
    const { git, commit, resolveBase } = await localRepo()
    await expect(resolveBase()).resolves.toBeNull()
    await commit()
    await expect(resolveBase()).resolves.toBe('refs/heads/team/trunk')
    await git('checkout', '--quiet', '--detach')
    await expect(resolveBase()).resolves.toBeNull()
  })
})
