import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
// Perf contract (#56293): the hourly cleanup runner re-proved every unmerged branch against an
// unchanged base, ~3.7s of merge-tree each; a repeat proof of the same commits now only resolves them.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  branchHasNoUnmergedChangesOnAnyTarget,
  type GitBranchCleanupExec
} from '#shared/git/branches/git-branch-cleanup'
import { GitCapabilityCache } from '#shared/git/commands/git-capability-cache'
import { findGitSubcommandIndex } from '#shared/git/commands/git-command-classification'
import * as gitRunner from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from './local-branch-merge-proof'

let root = ''

function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, stdio: 'pipe' })
}

async function commitFile(cwd: string, content: string): Promise<void> {
  await writeFile(join(cwd, 'shared.txt'), content)
  git(cwd, ['add', 'shared.txt'])
  git(cwd, ['commit', '-qm', content])
}

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-merge-proof-memo-')))
  git(root, ['init', '-q'])
  git(root, ['config', 'user.name', 'Orca Test'])
  git(root, ['config', 'user.email', 'orca@example.invalid'])
  await commitFile(root, 'base')
  git(root, ['branch', '-M', 'main'])
  git(root, ['checkout', '-qb', 'feature'])
  await commitFile(root, 'feature')
  git(root, ['checkout', '-q', 'main'])
  // Conflicting edits make this branch unmerged even when Git supports merge-tree.
  await commitFile(root, 'main')
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

describe('local branch merge proof memo', () => {
  it('keeps a timed-out merge unproven and retries the same commits', async () => {
    vi.setSystemTime(vi.getRealSystemTime() + 5_000)
    const original = gitRunner.gitExecFileAsync
    const deadlines: (number | undefined)[] = []
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      if (args.includes('merge-tree')) {
        deadlines.push(options.timeout)
        throw new GitCommandTimeoutError(options.timeout ?? 0)
      }
      return original(args, options)
    })
    for (const options of [
      { backgroundBranchProof: true },
      { backgroundBranchProof: true, timeout: 4_000 },
      {}
    ]) {
      await expect(
        localBranchHasNoUnmergedChanges({
          cwd: root,
          branchName: 'feature',
          targetRefs: ['refs/heads/main'],
          refreshRemoteTargets: false,
          options
        })
      ).resolves.toBe(false)
    }
    expect(deadlines).toEqual([15_000, 4_000, undefined])
  })

  it('answers a repeat proof of an unmerged branch without another merge', async () => {
    vi.setSystemTime(vi.getRealSystemTime() + 5_000)
    const runs = vi.spyOn(gitRunner, 'gitExecFileAsync')
    const countMerges = async () => {
      runs.mockClear()
      await expect(
        localBranchHasNoUnmergedChanges({
          cwd: root,
          branchName: 'feature',
          targetRefs: ['refs/heads/main'],
          refreshRemoteTargets: false
        })
      ).resolves.toBe(false)
      return runs.mock.calls.filter(([args]) => args.includes('merge-tree')).length
    }
    expect([await countMerges(), await countMerges()]).toEqual([1, 0])
  })

  // STA-34443 (#78313): a squash-merged row counted merges and listed its commits in two processes.
  it('reads the history of a squash-merged branch in one Git process', async () => {
    git(root, ['checkout', '-q', 'feature'])
    git(root, ['reset', '-q', '--hard', 'main'])
    for (const name of ['one.txt', 'two.txt']) {
      await writeFile(join(root, name), name)
      git(root, ['add', name])
      git(root, ['commit', '-qm', name])
    }
    git(root, ['checkout', '-q', 'main'])
    git(root, ['merge', '-q', '--squash', 'feature'])
    git(root, ['commit', '-qm', 'squash'])
    const prove = () =>
      localBranchHasNoUnmergedChanges({
        cwd: root,
        branchName: 'feature',
        targetRefs: ['refs/heads/main'],
        refreshRemoteTargets: false
      })
    await expect(prove()).resolves.toBe(true)

    const original = gitRunner.gitExecFileAsync
    const spawned: string[] = []
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      spawned.push(args[findGitSubcommandIndex(args)] ?? '')
      return original(args, options)
    })
    await expect(prove()).resolves.toBe(true)

    expect(spawned.slice(spawned.indexOf('merge-tree'))).toEqual(['merge-tree', 'rev-parse', 'log'])
  })

  // STA-22646 (#56293): an unsupported merge-tree must not add a tree read to each proof.
  it('uses six Git invocations per comparison when merge-tree --write-tree is unsupported', async () => {
    const capabilities = new GitCapabilityCache()
    const commands: string[] = []
    const runGit: GitBranchCleanupExec = async (args) => {
      const command = args[findGitSubcommandIndex(args)]
      commands.push(command)
      if (command === 'merge-tree') {
        throw new Error('error: unknown option --write-tree')
      }
      if (command === 'config') {
        throw Object.assign(new Error('no merge driver'), { code: 1 })
      }
      return { stdout: execFileSync('git', args, { cwd: root, encoding: 'utf8' }) }
    }
    const prove = () =>
      branchHasNoUnmergedChangesOnAnyTarget(runGit, 'feature', ['refs/heads/main'], capabilities)
    await expect(prove()).resolves.toBe(false)
    expect(commands).toContain('merge-tree')

    commands.length = 0
    await expect(prove()).resolves.toBe(false)
    expect(commands).toHaveLength(6)
    expect(commands).not.toContain('ls-tree')
  })
})
