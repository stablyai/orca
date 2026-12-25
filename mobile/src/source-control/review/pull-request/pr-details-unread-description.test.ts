// A re-read that lost the description must not replace one already loaded, on Refresh or in the background.
import { QueryClient } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../../../src/shared/github/work-items/work-item-types'
import { hostQueryOptions } from '../../../query/host-query'
import { hostQueryKey } from '../../../query/host-query-key'
import { makeClient } from '../../../session/mobile-session-bot.test-fixture'
import { fetchWorkItemDetails } from '../github-operations/github-pr-rpc'
import { prDetailsQuery } from './mobile-pr-queries'
import { rereadSidebarSlices } from './pr-sidebar-slice-operations'

vi.mock('../github-operations/github-pr-rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchWorkItemDetails: vi.fn()
}))

const item: GitHubWorkItemDetails['item'] = {
  id: 'PR_7',
  type: 'pr',
  number: 7,
  title: 'Title',
  state: 'open',
  url: 'https://github.com/acme/project/pull/7',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: 'octocat'
}
const moved = { ...item, updatedAt: '2026-01-02T00:00:00Z' }
const comment = { id: 1, author: 'a', authorAvatarUrl: '', body: 'New', createdAt: '', url: '' }
const loaded: GitHubWorkItemDetails = { item, body: 'The real text', comments: [] }
const unread: GitHubWorkItemDetails = {
  item: moved,
  body: '',
  bodyUnavailable: true,
  comments: [comment]
}
// The rest of the reply lands, so its newer updatedAt also ends the summary poll's re-reads.
const merged: GitHubWorkItemDetails = { item: moved, body: 'The real text', comments: [comment] }

const client = makeClient(vi.fn())
const target = { exec: 'local' as const, worktree: 'repo::/workspace' }
const input = { owner: 'acme', name: 'project', host: 'github.com', number: 7 }

function refresh(queryClient: QueryClient): Promise<void> {
  return rereadSidebarSlices({
    queryClient,
    hostId: 'host',
    client,
    target,
    isGitLabRepo: false,
    branchInput: null,
    checksInput: null,
    detailsInput: input,
    gitlabDetailsInput: null,
    slices: ['details']
  })
}

function reread(queryClient: QueryClient): Promise<void> {
  return queryClient.prefetchQuery({
    ...hostQueryOptions(prDetailsQuery, client, 'host', target, input),
    staleTime: 0,
    retry: false
  })
}

it.each([
  ['keeps a loaded description on a failed Refresh', refresh, loaded, unread, merged],
  ['keeps a loaded description on a failed re-read', reread, loaded, unread, merged],
  ['shows an unread description on a first open', reread, undefined, unread, unread],
  ['replaces an unread description once Refresh loads it', refresh, unread, loaded, loaded]
])('%s', async (_name, read, shown, answer, expected) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const key = hostQueryKey('host', prDetailsQuery.family, target, input)
  queryClient.setQueryData(key, shown)
  vi.mocked(fetchWorkItemDetails).mockResolvedValue({ ok: true, result: answer })
  await read(queryClient)
  expect(queryClient.getQueryData(key)).toEqual(expected)
  queryClient.clear()
})
