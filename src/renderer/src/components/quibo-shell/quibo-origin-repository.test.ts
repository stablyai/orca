import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { clearRepoSlugCacheEntry } from '../../lib/workspace/catalog/repo-slug-index'
import { appGithubRepository } from './quibo-github-facts-client'
import { readOriginRepository } from './quibo-origin-repository'

const fork: Repo = {
  id: 'fork',
  path: '/work/shop',
  displayName: 'shop',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git',
  gitRemoteIdentity: {
    canonicalKey: 'github.com/upstream-sample/shop-kit',
    remoteName: 'upstream',
    remoteUrl: 'https://github.com/upstream-sample/shop-kit.git'
  }
}

afterEach(() => {
  clearRepoSlugCacheEntry(fork.id)
  vi.unstubAllGlobals()
})

const stubOrigin = (origin: { owner: string; repo: string; host?: string } | null): void => {
  vi.stubGlobal('window', { api: { gh: { repoSlug: async () => origin } } })
}

it('names a fork by its origin, never by its upstream', async () => {
  stubOrigin({ owner: 'Acme', repo: 'Shop' })
  const origin = await readOriginRepository(fork)
  expect(origin).toBe('github.com/acme/shop')
  expect(appGithubRepository({ location: null }, origin)).toBe('acme/shop')
})

it('has no repository when only the upstream is on GitHub', async () => {
  stubOrigin(null)
  const origin = await readOriginRepository(fork)
  expect(origin).toBeNull()
  expect(appGithubRepository({ location: null }, origin)).toBeNull()
  expect(appGithubRepository({ location: 'gitlab.com/acme/shop' }, origin)).toBeNull()
})

it('keeps the host of a repository outside github.com', async () => {
  stubOrigin({ owner: 'acme', repo: 'shop', host: 'github.example.com' })
  const origin = await readOriginRepository(fork)
  expect(origin).toBe('github.example.com/acme/shop')
  expect(appGithubRepository({ location: null }, origin)).toBeNull()
})
