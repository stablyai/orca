import { beforeEach, expect, it, vi } from 'vitest'
import type { GitHubProjectViewError } from '../../../shared/github/projects/project-result-types'
import { fetchProjectViewsPage } from './project-view-config'

const { runGraphqlMock } = vi.hoisted(() => ({ runGraphqlMock: vi.fn() }))

vi.mock('./project-graphql', () => ({ runGraphql: runGraphqlMock }))

const serverErrorMessage =
  'Something went wrong while executing your query on 2026-12-01T00:00:00Z. Please include `ABCD:1234` when reporting this issue.'
const serverError: GitHubProjectViewError = { type: 'unknown', message: serverErrorMessage }
const retryError: GitHubProjectViewError = { type: 'unknown', message: 'retry failed' }
const project = {
  id: 'PVT_1',
  title: 'Roadmap',
  url: 'https://ghes.example.com/orgs/acme/projects/1',
  views: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [{ id: 'PVTV_1', number: 1, name: 'Board', layout: 'BOARD_LAYOUT' }]
  }
}

const failure = (error: GitHubProjectViewError) => ({
  ok: false,
  error,
  raw: { stderr: '', stdout: JSON.stringify({ errors: [{ message: error.message }] }) }
})
const success = { ok: true, data: { organization: { projectV2: project } } }

function mockVerticalGroupByResponses(
  withVerticalGroupBy: GitHubProjectViewError,
  withoutVerticalGroupBy: GitHubProjectViewError | null = null
): void {
  runGraphqlMock.mockImplementation(async (query: string) => {
    if (query.includes('verticalGroupByFields')) {
      return failure(withVerticalGroupBy)
    }
    return withoutVerticalGroupBy ? failure(withoutVerticalGroupBy) : success
  })
}

const queriedVerticalGroupBy = (): boolean[] =>
  runGraphqlMock.mock.calls.map(([query]) => String(query).includes('verticalGroupByFields'))

beforeEach(() => {
  runGraphqlMock.mockReset()
})

const fetchViews = (host: string) =>
  fetchProjectViewsPage({
    owner: 'acme',
    ownerType: 'organization',
    projectNumber: 1,
    host,
    after: null
  })

it('retries a GHES generic server error without caching the host', async () => {
  mockVerticalGroupByResponses(serverError)

  const result = await fetchViews('ghes.example.com')
  await fetchViews('ghes.example.com')

  expect(result).toMatchObject({ ok: true, views: [{ id: 'PVTV_1' }] })
  expect(queriedVerticalGroupBy()).toEqual([true, false, true, false])
})

it('keeps the GHES generic server error when its retry fails', async () => {
  mockVerticalGroupByResponses(serverError, retryError)

  const result = await fetchViews('ghes-failing.example.com')

  expect(result).toEqual({ ok: false, error: serverError, raw: expect.anything() })
  expect(queriedVerticalGroupBy()).toEqual([true, false])
})
