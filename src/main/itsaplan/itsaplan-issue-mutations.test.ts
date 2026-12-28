import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

const connected = vi.hoisted(() => ({ id: 'a' }))

vi.mock('./instance-credential-store', () => ({
  readItsaplanInstance: () => ({
    id: connected.id,
    appUrl: `https://${connected.id}.example.com`,
    apiUrl: `https://api.${connected.id}.example.com`
  }),
  readItsaplanApiKey: (id: string) => `key-${id}`
}))

import {
  itsaplanAddComment,
  itsaplanCreateIssue,
  itsaplanUpdateIssue
} from './itsaplan-issue-mutations'
import { clearItsaplanProjectCaches } from './itsaplan-project-queries'

const board = {
  project: { id: 5, ref: 'team.K', key: 'K', name: 'Kay' },
  columns: [{ id: 1, name: 'Todo', stateType: 'unstarted', position: 1 }],
  labels: [],
  assignees: []
}

const rawIssue = {
  id: 7,
  projectId: 5,
  sequenceNumber: 1,
  identifier: 'K-1',
  columnId: 1,
  assigneeUserId: null,
  delegateUserId: null,
  parentId: null,
  title: 'T',
  description: '',
  priority: null,
  labelIds: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

function serve(respond: (url: string, method: string) => { body: unknown; status?: number }) {
  const requests: string[] = []
  setMainHttpClient({
    fetch: async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      requests.push(`${method} ${url}`)
      const { body, status = 200 } = respond(url, method)
      return new Response(JSON.stringify(body), { status })
    },
    proxySession: () => null
  })
  return requests
}

afterEach(() => {
  connected.id = 'a'
  setMainHttpClient(null)
  clearItsaplanProjectCaches()
})

describe('writes after a reconnect', () => {
  it('sends nothing when the issue was chosen on another instance', async () => {
    const requests = serve(() => ({ body: rawIssue }))
    connected.id = 'b'
    const expectedInstanceId = 'a'

    const results = await Promise.all([
      itsaplanCreateIssue({ projectRef: 'team.K', title: 'T', expectedInstanceId }),
      itsaplanUpdateIssue({ issueId: 7, updates: { columnId: 1 }, expectedInstanceId }),
      itsaplanAddComment({ issueId: 7, body: 'hi', expectedInstanceId })
    ])

    expect(results.map((result) => result.ok)).toEqual([false, false, false])
    expect(requests).toEqual([])
  })

  it('creates on the instance whose board it read when the connection changes midway', async () => {
    const requests = serve((_url, method) => {
      connected.id = 'b'
      return { body: method === 'POST' ? rawIssue : board }
    })

    const result = await itsaplanCreateIssue({ projectRef: 'team.K', title: 'T' })

    expect(requests).toEqual([
      'GET https://api.a.example.com/projects/team.K',
      'POST https://api.a.example.com/projects/team.K/issues'
    ])
    expect(result).toMatchObject({ ok: true, issue: { url: 'https://a.example.com/issue/7' } })
  })
})

it('does not save an update whose project cannot be read', async () => {
  const requests = serve((url) =>
    url.endsWith('/issues/7') ? { body: rawIssue } : { body: {}, status: 503 }
  )

  const result = await itsaplanUpdateIssue({
    issueId: 7,
    projectRef: 'team.K',
    updates: { columnId: 1 }
  })

  expect(result.ok).toBe(false)
  expect(requests.filter((request) => request.startsWith('PATCH'))).toEqual([])
})
