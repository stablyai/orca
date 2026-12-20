// A stopped WSL distro says nothing about a project's GitHub remote, so it must not cache "no slug".
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { clearRepoSlugCacheEntry, resolveRepoSlug } from './repo-slug-index'

const repo: Repo = {
  id: 'repo-wsl-refusal',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
  displayName: 'app',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

afterEach(() => {
  clearRepoSlugCacheEntry(repo.id)
  vi.unstubAllGlobals()
})

it('asks again after a stopped-distro refusal instead of remembering no slug', async () => {
  const repoSlug = vi
    .fn()
    .mockRejectedValueOnce(new Error(wslDistroStoppedMessage('Ubuntu')))
    .mockResolvedValueOnce({ owner: 'acme', repo: 'app' })
  vi.stubGlobal('window', { api: { gh: { repoSlug } } })

  expect(await resolveRepoSlug(repo)).toBeNull()
  expect(await resolveRepoSlug(repo)).toBe('acme/app')
})
