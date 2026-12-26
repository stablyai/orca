import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import * as glab from '../../gitlab/projects/glab-remote-web-origin'
import { enrichMissingRepoGitRemoteIdentities } from './repo-git-remote-identity-enrichment'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function createRepo() {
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
  return { path, repo, store, enrichUntilChanged }
}

// Real Git; without the re-check the project stays out of Tasks.
it('finds a remote added after the project had none once its Git config changes', async () => {
  const { path, repo, enrichUntilChanged } = createRepo()
  await enrichUntilChanged()
  expect(repo.gitRemoteIdentity).toBeNull()

  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'], {
    cwd: path
  })
  await enrichUntilChanged(repo.id)
  expect(repo.gitRemoteIdentity?.canonicalKey).toBe('github.com/acme/widgets')
})

it('publishes the replacement remote when config changes during web origin enrichment', async () => {
  const { path, repo, store, enrichUntilChanged } = createRepo()
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/first.git'], {
    cwd: path
  })
  using _origin = vi.spyOn(glab, 'withGlabWebOrigin').mockImplementationOnce(async (identity) => {
    execFileSync(
      'git',
      ['remote', 'set-url', 'origin', 'https://github.com/acme/replacement.git'],
      {
        cwd: path
      }
    )
    enrichMissingRepoGitRemoteIdentities(store, { recheckRepoId: repo.id })
    return identity
  })

  await enrichUntilChanged()
  expect(repo.gitRemoteIdentity?.canonicalKey).toBe('github.com/acme/replacement')
})
