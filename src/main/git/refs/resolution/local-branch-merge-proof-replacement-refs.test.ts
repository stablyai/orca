import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { localBranchHasNoUnmergedChanges } from './local-branch-merge-proof'

let root = ''

function git(args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()
}

async function commitFile(name: string, content: string): Promise<void> {
  await writeFile(join(root, name), content)
  git(['add', name])
  git(['commit', '-qm', `${name} ${content}`])
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-merge-proof-replace-')))
  git(['init', '-q'])
  git(['config', 'user.name', 'Orca Test'])
  git(['config', 'user.email', 'orca@example.invalid'])
  await commitFile('base.txt', 'base')
  git(['branch', '-M', 'main'])
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.each([
  ['stays in place', false],
  ['is removed between the two cherry-mark walks', true]
])(
  'keeps a branch whose unpicked commit a replacement ref hides when the ref %s',
  async (_label, removeAfterFirstWalk) => {
    git(['checkout', '-qb', 'feature'])
    await commitFile('unique.txt', 'unpicked')
    await commitFile('fix.txt', 'fix')
    const fixOid = git(['rev-parse', 'HEAD'])
    git(['checkout', '-q', 'main'])
    await commitFile('main-only.txt', 'main')
    git(['cherry-pick', fixOid])
    await commitFile('fix.txt', 'main edit')
    // The same fix committed straight onto the base, so the replaced history has no unpicked commit.
    git(['checkout', '-q', '--detach', 'main~3'])
    await commitFile('fix.txt', 'fix')
    git(['replace', fixOid, 'HEAD'])
    git(['checkout', '-q', 'main'])

    const original = gitRunner.gitExecFileAsync
    let walks = 0
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      const result = await original(args, options)
      if (removeAfterFirstWalk && args.includes('--cherry-mark') && (walks += 1) === 1) {
        git(['replace', '-d', fixOid])
      }
      return result
    })

    await expect(
      localBranchHasNoUnmergedChanges({
        cwd: root,
        branchName: 'feature',
        targetRefs: ['refs/heads/main'],
        refreshRemoteTargets: false
      })
    ).resolves.toBe(false)
  }
)
