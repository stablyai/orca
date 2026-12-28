import { describe, expect, it } from 'vitest'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import { useAppStore } from '@/store/index'
import {
  buildCheckRunDetailsFixBasePrompt,
  resolveCheckRunDetailsFixRepo
} from './check-run-details-fix-context'

const worktreeId = 'app::/src/fix'
const hosts = ['local', 'runtime:box'] as const
const repos = hosts.map((host) => ({
  id: 'app',
  path: '/src/app',
  displayName: host,
  badgeColor: '',
  addedAt: 0,
  executionHostId: host
}))
const worktrees = hosts.map((hostId) => ({
  id: worktreeId,
  repoId: 'app',
  path: '/src/fix',
  branch: 'refs/heads/fix',
  hostId
}))
const prCache = Object.fromEntries(
  repos.map((repo, index) => [
    getGitHubPRCacheKey(repo.path, repo.id, 'fix', null, null, repo.executionHostId, true),
    { data: { number: index + 1, title: repo.displayName, url: '', state: 'open' }, fetchedAt: 0 }
  ])
)
const check = { name: 'build', status: 'completed', conclusion: 'failure', url: null } as const

describe('Check details Fix with AI for a worktree id on two hosts', () => {
  it('builds the prompt from the host the check tab belongs to', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
    useAppStore.setState({
      repos,
      worktreesByRepo: { app: worktrees },
      openFiles: [{ id: 'tab', worktreeId, mode: 'check-details', runtimeEnvironmentId: 'box' }],
      prCache
    } as never)

    expect(resolveCheckRunDetailsFixRepo(worktreeId, 'tab')?.executionHostId).toBe('runtime:box')
    const prompt = buildCheckRunDetailsFixBasePrompt({
      worktreeId,
      tabId: 'tab',
      check,
      details: null
    })
    expect(prompt).toContain('runtime:box')
  })
})
