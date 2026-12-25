import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { enrichMissingRepoGitRemoteIdentities } from './repo-git-remote-identity-enrichment'

const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

// Real Git; without either re-check the project stays out of Tasks until the app is restarted.
it.each(['its Git config changes', 'five minutes pass'])(
  'finds a remote added after the project had none once %s',
  async (trigger) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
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
    const onChanged = vi.fn()
    enrichMissingRepoGitRemoteIdentities(store, { onChanged })
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(repo.gitRemoteIdentity).toBeNull()

    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'], {
      cwd: path
    })
    if (trigger === 'five minutes pass') {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    } else {
      enrichMissingRepoGitRemoteIdentities(store, { onChanged, recheckRepoId: repo.id })
    }
    await vi.waitFor(() =>
      expect(repo.gitRemoteIdentity?.canonicalKey).toBe('github.com/acme/widgets')
    )
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
  }
)
