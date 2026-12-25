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

vi.mock(import('@/runtime/hosts/capabilities/local-runtime-capabilities'), async (original) => ({
  ...(await original()),
  readLocalRuntimeCapabilities: () => ['github.idle-preview.v1']
}))

const repo = { id: 'app', path: '/app', displayName: 'app', addedAt: 0, badgeColor: '' }
const peek = {
  githubRepo: { repo, identityKeys: ['acme/app'], referenceRepo: null },
  githubRoutingAuthorityKey: null,
  webPreviews: null
}
const href = (number: number): string => `https://github.com/acme/app/pull/${number}`

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState({ repos: [] })
})

it('cancels pending intent and retries a refused issue once for the joined card', async () => {
  vi.useFakeTimers()
  useAppStore.setState({ repos: [repo] })
  const early = Promise.withResolvers<GitHubWorkItem | null>()
  const item: GitHubWorkItem = {
    id: 'pr:6',
    type: 'pr',
    number: 6,
    title: 'Six',
    state: 'open',
    url: href(6),
    labels: [],
    updatedAt: '',
    author: null,
    repoId: 'app'
  }
  const lookup = vi
    .mocked(lookupGitHubWorkItemByOwnerRepoForSource)
    .mockReturnValueOnce(early.promise)
    .mockResolvedValueOnce(item)
  for (const number of [1, 2, 3, 4, 5]) {
    const leave = prefetchGitHubLinkPeek(peek, href(number))
    await Promise.resolve()
    leave()
  }
  prefetchGitHubLinkPeek(peek, 'https://github.com/acme/app/issues/6')
  await vi.advanceTimersByTimeAsync(0)
  const asked = () => lookup.mock.calls.map(([args]) => [args.number, Boolean(args.speculative)])
  expect(asked()).toEqual([[6, true]])

  const opened = loadGitHubLinkPreview(repo, {
    slug: { owner: 'acme', repo: 'app', host: 'github.com' },
    number: 6,
    type: 'issue'
  })
  await vi.advanceTimersByTimeAsync(0)
  early.resolve(null)
  await expect(opened).resolves.toEqual(item)
  expect(asked()).toEqual([
    [6, true],
    [6, false]
  ])
})
