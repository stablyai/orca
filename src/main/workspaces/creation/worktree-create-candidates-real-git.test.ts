import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { getSuffixAfterHighestTakenBranch } from './worktree-create-candidates'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

describe('getSuffixAfterHighestTakenBranch', () => {
  it('orders suffixes as numbers and ignores branches with another base name', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-branch-suffix-'))
    roots.push(cwd)
    await gitExecFileAsync(['init', '--quiet'], { cwd })
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
    await gitExecFileAsync(
      [...identity, 'commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'base'],
      { cwd }
    )
    const refs = [
      'refs/heads/alice/demo-99',
      'refs/heads/alice/demo-100',
      'refs/heads/alice/demo-extra-900',
      'refs/heads/alice/demo-901x',
      'refs/heads/bob/demo-902',
      'refs/remotes/origin/alice/demo-120'
    ]
    for (const ref of refs) {
      await gitExecFileAsync(['update-ref', ref, 'HEAD'], { cwd })
    }

    expect(await getSuffixAfterHighestTakenBranch(cwd, 'alice/demo-100', 100, {})).toBe(121)
    expect(await getSuffixAfterHighestTakenBranch(cwd, 'alice/free-100', 100, {})).toBe(101)
  })
})
