import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { enrichMissingRepoGitRemoteIdentities } from './repo-git-remote-identity-enrichment'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

// Real Git; without the re-check the project stays out of Tasks.
it('finds a remote added after the project had none once its Git config changes', async () => {
  const path = mkdtempSync(join(tmpdir(), 'orca-late-remote-'))
  roots.push(path)
  execFileSync('git', ['init', '-q', path])
  const repo: Repo = { id: path, path, displayName: 'late', badgeColor: 'blue', addedAt: 0 }
  const store = {
    getRepos: () => [repo],
    getProjects: () => [],
    getSettings: () => ({}),
    updateRepo: (_target: unknown, updates: Partial<Repo>) => Object.assign(repo, updates)
  }
  const enrichUntilChanged = (recheckRepoId?: string): Promise<void> =>
    new Promise((resolve) => {
      enrichMissingRepoGitRemoteIdentities(store, { onChanged: resolve, recheckRepoId })
    })
  await enrichUntilChanged()
  expect(repo.gitRemoteIdentity).toBeNull()

  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'], {
    cwd: path
  })
  await enrichUntilChanged(repo.id)
  expect(repo.gitRemoteIdentity?.canonicalKey).toBe('github.com/acme/widgets')
})

it('rejects a probe snapshot when the remote URL changed but the canonical key did not', async () => {
  const { hasSameGitRemoteIdentity } = await import('./repo-git-remote-identity-enrichment')
  const makeRepo = (remoteUrl: string): Repo => ({
    id: 'repo',
    kind: 'git',
    path: '/workspace/repo',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    gitRemoteIdentity: { canonicalKey: 'ghe.example/owner/repo', remoteName: 'origin', remoteUrl }
  })
  expect(
    hasSameGitRemoteIdentity(
      makeRepo('ssh://git@ghe.example:2222/owner/repo.git'),
      makeRepo('ssh://git@ghe.example:3333/owner/repo.git')
    )
  ).toBe(false)
})
