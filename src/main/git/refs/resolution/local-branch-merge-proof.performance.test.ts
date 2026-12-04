// Perf contract (#56293): the hourly cleanup runner re-proved every unmerged branch against an
// unchanged base, ~3.7s of merge-tree each; a repeat proof of the same commits now only resolves them.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

describe('local branch merge proof memo', () => {
  it('answers a repeat "not landed" proof of unchanged commits without re-running it', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-merge-proof-memo-')))
    git(root, ['init', '-q'])
    git(root, ['config', 'user.name', 'Orca Test'])
    git(root, ['config', 'user.email', 'orca@example.invalid'])
    await commitFile(root, 'base')
    git(root, ['branch', '-M', 'main'])
    git(root, ['checkout', '-qb', 'feature'])
    await commitFile(root, 'feature')
    git(root, ['checkout', '-q', 'main'])
    // A conflicting edit makes merge-tree exit 1, the common "not landed" answer.
    await commitFile(root, 'main')
    // Settle past the racy-write margin the object-store scope requires.
    vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
    const prove = () =>
      localBranchHasNoUnmergedChanges({
        cwd: root,
        branchName: 'feature',
        targetRefs: ['refs/heads/main'],
        refreshRemoteTargets: false
      })
    await expect(prove()).resolves.toBe(false)

    const original = gitRunner.gitExecFileAsync
    const spawned: string[] = []
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation((args, options) => {
      spawned.push(args[0] ?? '')
      return original(args, options)
    })
    await expect(prove()).resolves.toBe(false)

    expect(spawned).toEqual(['rev-parse', 'rev-parse'])
  })
})
