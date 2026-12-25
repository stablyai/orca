// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { prefetchGitHubLinkPeek } from './github-hover-prefetch'
import { loadGitHubLinkPreview } from './native-chat-github-link-preview'

vi.mock('@/lib/work-items/github/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemByOwnerRepoForSource: vi.fn()
}))

const repo = { id: 'app', path: '/app', displayName: 'app', addedAt: 0, badgeColor: '' }
const peek = {
  githubRepo: { repo, identityKeys: ['acme/app'], referenceRepo: null },
  githubRoutingAuthorityKey: null,
  webPreviews: null
}

afterEach(() => useAppStore.setState({ repos: [] }))

it('sends two lookups for a pointer sweeping five links, and an opened card joins its own', async () => {
  useAppStore.setState({ repos: [repo] })
  const answers = new Map<number, PromiseWithResolvers<GitHubWorkItem | null>>()
  vi.mocked(lookupGitHubWorkItemByOwnerRepoForSource).mockImplementation(({ number }) => {
    const answer = Promise.withResolvers<GitHubWorkItem | null>()
    answers.set(number, answer)
    return answer.promise
  })
  for (const number of [1, 2, 3, 4, 5]) {
    const leave = prefetchGitHubLinkPeek(peek, `https://github.com/acme/app/pull/${number}`)
    await Promise.resolve()
    leave()
  }
  await vi.waitFor(() => expect([...answers.keys()]).toEqual([1, 2]))

  const item: GitHubWorkItem = {
    id: 'pr:2',
    type: 'pr',
    number: 2,
    title: 'Two',
    state: 'open',
    url: 'https://github.com/acme/app/pull/2',
    labels: [],
    updatedAt: '',
    author: null,
    repoId: 'app'
  }
  const opened = loadGitHubLinkPreview(repo, {
    slug: { owner: 'acme', repo: 'app', host: 'github.com' },
    number: 2,
    type: 'pr'
  })
  answers.get(1)?.resolve(null)
  answers.get(2)?.resolve(item)
  await expect(opened).resolves.toEqual(item)
  expect([...answers.keys()]).toEqual([1, 2])
})
