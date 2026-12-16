import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  GitHubWorkItem,
  ListWorkItemsResult
} from '../../../../../shared/github/work-items/work-item-types'

type Envelope = ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>

const initial = useAppStore.getState()
const ORIGIN = { owner: 'me', repo: 'widgets' }
const UPSTREAM = { owner: 'acme', repo: 'widgets' }
const REPO: Repo = {
  id: 'repo-1',
  path: '/work/widgets',
  displayName: 'widgets',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git',
  executionHostId: 'local',
  issueSourcePreference: 'origin'
}
const ROW: Omit<GitHubWorkItem, 'repoId'> = {
  id: 'issue-1',
  type: 'issue',
  number: 1,
  title: 'Widget breaks',
  state: 'open',
  url: 'https://github.com/me/widgets/issues/1',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null
}

function envelope(issues: typeof ORIGIN, items: Envelope['items']): Envelope {
  return {
    items,
    sources: { issues, prs: ORIGIN, originCandidate: ORIGIN, upstreamCandidate: UPSTREAM }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

it('a fetch after its owner retires does not join the retired request', async () => {
  let deliverRetired: (value: Envelope) => void = () => {}
  const listWorkItems = vi.fn(async (args: { query?: string }): Promise<Envelope> =>
    args.query === 'is:open'
      ? new Promise((resolve) => {
          deliverRetired = resolve
        })
      : // The host reports upstream issues for an origin-pinned repo, which retires the owner.
        envelope(UPSTREAM, [])
  )
  vi.stubGlobal('window', { api: { gh: { listWorkItems } } })
  useAppStore.setState({ repos: [REPO] })
  const { fetchWorkItems } = useAppStore.getState()

  const retired = fetchWorkItems(REPO.id, REPO.path, 10, 'is:open')
  await vi.waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(1))
  await fetchWorkItems(REPO.id, REPO.path, 10, 'is:closed')
  listWorkItems.mockResolvedValue(envelope(ORIGIN, [ROW]))

  const remount = fetchWorkItems(REPO.id, REPO.path, 10, 'is:open')
  deliverRetired(envelope(ORIGIN, [ROW]))

  await expect(retired).resolves.toBeUndefined()
  await expect(remount).resolves.toEqual([expect.objectContaining({ id: ROW.id })])
})
