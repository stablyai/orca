import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  GitHubWorkItem,
  ListWorkItemsResult
} from '../../../../../shared/github/work-items/work-item-types'

type Envelope = ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>

const initial = useAppStore.getState()
const QUERY = 'is:issue is:closed'
const LIMIT = 3

function repo(name: string, issueSourcePreference: Repo['issueSourcePreference']): Repo {
  return {
    id: name,
    path: `/work/${name}`,
    displayName: name,
    badgeColor: '#000',
    addedAt: 0,
    kind: 'git',
    executionHostId: 'local',
    issueSourcePreference
  }
}

function envelope(name: string, numbers: number[]): Envelope {
  const source = { owner: 'me', repo: name }
  return {
    items: numbers.map((number) => ({
      id: `${name}-${number}`,
      type: 'issue',
      number,
      title: `Issue ${number}`,
      state: 'closed',
      url: `https://github.com/me/${name}/issues/${number}`,
      labels: [],
      updatedAt: '2026-01-01T00:00:00Z',
      author: null
    })),
    sources: { issues: source, prs: source, originCandidate: source, upstreamCandidate: null }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

// One test: the store's source collections outlive setState resets, so a second test would inherit this one's state.
it('an empty page clears the page count only when its repo had counted rows, across source switches', async () => {
  const quiet = repo('quiet', 'auto')
  const busy = repo('busy', 'origin')
  const pages = new Map([
    [quiet.path, envelope(quiet.id, [])],
    [busy.path, envelope(busy.id, [9, 8, 7])]
  ])
  const totals = new Map([
    [quiet.path, 0],
    [busy.path, 9]
  ])
  vi.stubGlobal('window', {
    api: {
      gh: {
        listWorkItems: vi.fn(async (args: { repoPath: string }) => pages.get(args.repoPath)),
        countWorkItems: vi.fn(async (args: { repoPath: string }) => totals.get(args.repoPath))
      }
    }
  })
  useAppStore.setState({ repos: [quiet, busy] })
  const store = useAppStore.getState()
  const collections = store.githubSourceCollections
  const repos = [quiet, busy].map((r) => ({ repoId: r.id, path: r.path }))
  const read = (r: Repo) => store.fetchWorkItems(r.id, r.path, LIMIT, QUERY, { force: true })
  const pageCount = () => {
    const scopes = useAppStore.getState().repos.map((r) => collections.capture(r).scope)
    return collections.count(collections.countKey(scopes, QUERY, LIMIT))?.totalPages
  }

  await Promise.all([quiet, busy].map(read))
  await expect(store.countWorkItemsAcrossRepos(repos, QUERY, LIMIT)).resolves.toMatchObject({
    totalCount: 9,
    totalPages: 3
  })
  await read(quiet)
  expect(pageCount()).toBe(3)

  collections.settle(collections.begin(useAppStore.getState().repos[0], 'origin'), true)
  await read(useAppStore.getState().repos[0])
  expect(pageCount()).toBe(3)

  pages.set(busy.path, envelope(busy.id, []))
  await read(busy)
  expect(pageCount()).toBeUndefined()
})
