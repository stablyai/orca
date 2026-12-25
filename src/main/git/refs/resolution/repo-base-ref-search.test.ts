import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { searchBaseRefDetails } from './repo-base-ref-search'

let repo: string

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-base-ref-search-')))
})

afterEach(async () => {
  await rm(repo, { recursive: true, force: true, maxRetries: 3 })
})

it('lists the branch with exactly the typed name when others fill the page', async () => {
  const git = (...args: string[]) => gitExecFileAsync(args, { cwd: repo })
  await git('init', '--initial-branch=main')
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  await git(...identity, 'commit', '--allow-empty', '-m', 'init')
  // One commit for all, so refs come by name and the wanted one is last.
  for (const branch of ['backport-1-to-release/2.4', 'backport-2-to-release/2.4', 'release/2.4']) {
    await git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD')
  }

  expect(await searchBaseRefDetails(repo, 'release/2.4', 2)).toEqual([
    { refName: 'refs/remotes/origin/release/2.4', localBranchName: 'release/2.4' },
    {
      refName: 'refs/remotes/origin/backport-1-to-release/2.4',
      localBranchName: 'backport-1-to-release/2.4'
    }
  ])
})
