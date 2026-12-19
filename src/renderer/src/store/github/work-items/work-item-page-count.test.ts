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

function repo(name: string): Repo {
  return {
    id: name,
    path: `/work/${name}`,
    displayName: name,
    badgeColor: '#000',
    addedAt: 0,
    kind: 'git',
    executionHostId: 'local',
    issueSourcePreference: 'origin'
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

const QUIET = repo('quiet')
const BUSY = repo('busy')
const pages = new Map<string, Envelope>()
const totals = new Map<string, number>()

function stubHost(quiet: Repo) {
  pages.set(quiet.path, envelope(quiet.id, []))
  pages.set(BUSY.path, envelope('busy', [9, 8, 7]))
  totals.set(quiet.path, 0)
  totals.set(BUSY.path, 9)
  vi.stubGlobal('window', {
    api: {
      gh: {
        listWorkItems: vi.fn(async (args: { repoPath: string }) => pages.get(args.repoPath)),
        countWorkItems: vi.fn(async (args: { repoPath: string }) => totals.get(args.repoPath))
      }
    }
  })
  useAppStore.setState({ repos: [quiet, BUSY] })
  const store = useAppStore.getState()
  const repos = [quiet, BUSY].map((r) => ({ repoId: r.id, path: r.path }))
  return { store, repos, collections: store.githubSourceCollections }
}

async function countedLanding() {
  const { store, repos } = stubHost(QUIET)
  await Promise.all(repos.map((r) => store.fetchWorkItems(r.repoId, r.path, LIMIT, QUERY)))
  await expect(store.countWorkItemsAcrossRepos(repos, QUERY, LIMIT)).resolves.toMatchObject({
    totalCount: 9,
    totalPages: 3
  })
  const collections = store.githubSourceCollections
  const key = collections.countKey(
    [QUIET, BUSY].map((r) => collections.capture(r).scope),
    QUERY,
    LIMIT
  )
  return { store, repos, collections, key }
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

it('an empty page clears the shared page count only when that repo had counted rows', async () => {
  const { store, collections, key } = await countedLanding()

  await store.fetchWorkItems(QUIET.id, QUIET.path, LIMIT, QUERY, { force: true })
  expect(collections.count(key)?.totalPages).toBe(3)

  pages.set(BUSY.path, envelope('busy', []))
  await store.fetchWorkItems(BUSY.id, BUSY.path, LIMIT, QUERY, { force: true })
  expect(collections.count(key)).toBeUndefined()
})

it('a count carried across source switches keeps the zero of the repo that switched', async () => {
  // Its own repo, so the order its source scopes were first read in comes from this test alone.
  const calm: Repo = { ...repo('calm'), issueSourcePreference: 'auto' }
  const { store, repos, collections } = stubHost(calm)
  const read = () => store.fetchWorkItems(calm.id, calm.path, LIMIT, QUERY, { force: true })
  const switchCalm = async (preference: Repo['issueSourcePreference']) => {
    collections.settle(collections.begin(useAppStore.getState().repos[0], preference), true)
    await read()
  }
  await Promise.all(repos.map((r) => store.fetchWorkItems(r.repoId, r.path, LIMIT, QUERY)))
  await switchCalm('origin')
  await switchCalm('auto')
  await store.countWorkItemsAcrossRepos(repos, QUERY, LIMIT)

  await switchCalm('origin')
  const scopes = useAppStore.getState().repos.map((r) => collections.capture(r).scope)
  expect(collections.count(collections.countKey(scopes, QUERY, LIMIT))?.totalPages).toBe(3)
})
