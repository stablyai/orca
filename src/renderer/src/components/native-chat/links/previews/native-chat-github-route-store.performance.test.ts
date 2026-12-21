// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { clearRepoSlugCacheValues, rememberRepoSlug } from '@/lib/workspace/catalog/repo-slug-cache'
import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { createGitHubPreviewRouteStore } from './native-chat-github-route-store'
import { loadRoutedGitHubLinkPreview } from './native-chat-github-link-preview'

vi.mock('@/lib/work-items/github/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemByOwnerRepoForSource: vi.fn(async () => null)
}))

const repos = Array.from({ length: 100 }, (_, i) => ({
  id: String(i),
  path: `/repos/${i}`,
  displayName: String(i),
  addedAt: 0,
  badgeColor: ''
}))
const link = { slug: { owner: 'acme', repo: 'app' }, number: 42, type: 'pr' } as const
const slug = vi.fn()

afterEach(() => {
  useAppStore.setState({ repos: [] })
  clearRepoSlugCacheValues()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function openRoute() {
  vi.stubGlobal('api', { gh: { repoSlug: slug } })
  useAppStore.setState({ repos })
  const route = createGitHubPreviewRouteStore(repos, 'local', link, 'known')
  return () => loadRoutedGitHubLinkPreview('local', link, route)
}

it('joins the workspace lookup before using another cached account', async () => {
  rememberRepoSlug('local:1', 'acme/other')
  const load = openRoute()
  const request = load()
  slug.mockResolvedValueOnce(link.slug)
  await resolveRepoSlug(repos[0])
  await request
  expect(slug).toHaveBeenCalledTimes(1)
  expect(lookupGitHubWorkItemByOwnerRepoForSource).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ repoId: '0' })
  )
})

it('starts no discovery and joins a later batch across route promotions', async () => {
  const load = openRoute()
  await load()
  expect(slug).not.toHaveBeenCalled()
  useAppStore.setState({ repos: [...repos] })
  await load()
  expect(slug).not.toHaveBeenCalled()
  useAppStore.setState({ repos })
  const pending = repos.slice(0, 3).map((repo) => {
    const result = Promise.withResolvers<typeof link.slug>()
    slug.mockReturnValueOnce(result.promise)
    return { result, done: resolveRepoSlug(repo) }
  })
  const requests: ReturnType<typeof load>[] = []
  for (const { result, done } of pending.toReversed()) {
    result.resolve(link.slug)
    await done
    requests.push(load())
  }
  await Promise.all(requests)
  expect(slug).toHaveBeenCalledTimes(3)
  expect(lookupGitHubWorkItemByOwnerRepoForSource).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ repoId: '0' })
  )
})
