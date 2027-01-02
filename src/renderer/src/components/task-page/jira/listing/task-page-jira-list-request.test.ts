// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { JiraIssue, JiraSite, JiraSiteError } from '#shared/jira/jira-types'
import { resolveTaskPageJiraIssues } from './task-page-jira-cache-selectors'
import { loadTaskPageJiraIssues } from './task-page-jira-list-request'

const sites = ['a', 'b'].map((id): JiraSite => ({
  id,
  siteUrl: `https://${id}.example.test`,
  email: `dev@${id}.example.test`,
  displayName: id,
  accountId: id
}))
const project = { id: 'p', key: 'ABC', name: 'Alpha', siteId: 'a' }
const issue: JiraIssue = {
  id: '1',
  key: 'ABC-1',
  siteId: 'a',
  title: 'old',
  url: 'https://a.example.test/browse/ABC-1',
  project,
  issueType: { id: '1', name: 'Task' },
  status: { id: '1', name: 'Open', categoryKey: 'new', categoryName: 'To Do' },
  labels: [],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z'
}
const searchIssues = vi.fn()
const listIssues = vi.fn()
const status = vi.fn()

async function load(query: string) {
  const missing: JiraSiteError[] = []
  const { issues } = await loadTaskPageJiraIssues({
    linkedRefs: null,
    query,
    favourite: null,
    isSavedJql: false,
    preset: 'assigned',
    statuses: [],
    currentSprint: false,
    projectFilter: null,
    keyLookupProjects: [project],
    selectedSiteId: 'all',
    sourceContext: null,
    force: false,
    onQueryTooLong: () => {},
    onSiteErrors: (errors) => missing.push(...errors)
  })
  return { issues, missing: missing.map((error) => error.siteHost) }
}

beforeEach(async () => {
  vi.resetAllMocks()
  status.mockResolvedValue({ connected: true, viewer: null, sites, selectedSiteId: 'all' })
  vi.stubGlobal('api', { ...window.api, jira: { searchIssues, listIssues, status } })
  useAppStore.setState({ jiraSearchCache: {} })
  await useAppStore.getState().checkJiraConnection()
})

afterEach(() => vi.useRealTimers())

it('names the site when a number lookup fails and the text search finds nothing', async () => {
  searchIssues.mockImplementation(async ({ siteId }) => {
    if (siteId === 'a') {
      throw new Error('Error 500: down')
    }
    return { items: [] }
  })

  expect(await load('23')).toEqual({ issues: [], missing: ['a.example.test'] })
})

it('keeps an edit to a list with a site missing when the cache is full', async () => {
  const now = Date.UTC(2026, 11, 20)
  vi.useFakeTimers({ now, toFake: ['Date'] })
  useAppStore.setState({
    jiraSearchCache: Object.fromEntries(
      Array.from({ length: 150 }, (_, index) => [`${index}`, { data: [], fetchedAt: now - 1000 }])
    )
  })
  const errors = [{ siteId: 'b', siteHost: 'b.example.test', message: 'Error 401: no' }]
  listIssues.mockResolvedValue({ items: [issue], errors })
  await load('')
  useAppStore.getState().patchJiraIssue('ABC-1', { title: 'edited' }, { siteId: 'a' })

  const { jiraIssueCache, jiraSearchCache } = useAppStore.getState()
  const shown = resolveTaskPageJiraIssues([issue], jiraIssueCache, jiraSearchCache)
  expect(shown[0].title).toBe('edited')
  expect(await load('')).toEqual({
    issues: [{ ...issue, title: 'edited' }],
    missing: ['b.example.test']
  })
  expect(listIssues).toHaveBeenCalledTimes(1)
})

it('reads again when a login starts working while its failed read is still on the way', async () => {
  const refused = sites.map((site) => ({ ...site, accessRefused: site.id === 'b' }))
  status.mockResolvedValueOnce({
    connected: true,
    viewer: null,
    sites: refused,
    selectedSiteId: 'all'
  })
  await useAppStore.getState().checkJiraConnection()
  const late = Promise.withResolvers<unknown>()
  listIssues.mockReturnValueOnce(late.promise).mockResolvedValue({ items: [issue] })
  const first = load('')
  await vi.waitFor(() => expect(listIssues).toHaveBeenCalled())
  await useAppStore.getState().checkJiraConnection()
  late.resolve({
    items: [issue],
    errors: [{ siteId: 'b', siteHost: 'b.example.test', message: 'Error 401: no' }]
  })
  expect((await first).missing).toEqual(['b.example.test'])

  expect(await load('')).toEqual({ issues: [issue], missing: [] })
})
