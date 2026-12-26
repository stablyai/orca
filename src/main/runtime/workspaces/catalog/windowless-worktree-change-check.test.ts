import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { notifyWorktreeActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RepoWorktreeScans } from './repo-worktree-scans'
import { installWindowlessWorktreeChangeCheck } from './windowless-worktree-change-check'

let cleanup: (() => void)[] = []

afterEach(() => {
  for (const clean of cleanup.toReversed()) {
    clean()
  }
  cleanup = []
})

it('lists a worktree a shell command made, without a window and before the scan cache ends', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-windowless-worktrees-')))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const repoPath = join(root, 'repo')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-q', repoPath)
  git(
    '-C',
    repoPath,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'a'
  )
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only repos, projects, settings and metadata.
  const store = {
    getRepos: () => [repo],
    getProjects: () => [],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => ({})
  } as unknown as RuntimeStore
  const repoScans = new RepoWorktreeScans({ getStore: () => store, requireStore: () => store })
  const announced: string[] = []
  cleanup.push(
    installWindowlessWorktreeChangeCheck({
      getRepos: () => [repo],
      repoScans,
      announce: (repoId) => {
        announced.push(repoId)
        repoScans.invalidate(repoId)
      }
    })
  )
  const listed = async () => (await repoScans.list(repo)).worktrees.map((row) => row.path)
  expect(await listed()).toEqual([repoPath])

  git('-C', repoPath, 'worktree', 'add', '-q', '-b', 'feature', join(root, 'feature'))
  notifyWorktreeActivity(`repo-1::${repoPath}`)

  await vi.waitFor(() => expect(announced).toEqual(['repo-1']), { timeout: 5_000 })
  expect(await listed()).toEqual([repoPath, join(root, 'feature')])
})
