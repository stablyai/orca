import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetch = vi.hoisted(() => vi.fn<typeof globalThis.fetch>())

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch, proxySession: () => null })
}))
vi.mock('../network/proxy-settings', () => ({
  ensureElectronProxyFromEnvironment: vi.fn(async () => undefined)
}))
vi.mock('./credential-store', () => ({
  readConnection: vi.fn(async () => ({
    site: { baseUrl: 'https://yt.example/track' },
    token: 'test-token'
  }))
}))

const { createYouTrackSubtaskForAgents, linkYouTrackIssuesForAgents } =
  await import('./agent-access')

const worktrees = {
  showTerminal: vi.fn(),
  worktreeById: vi.fn(),
  worktreeForPath: vi.fn()
}

const linkTypes = [
  {
    id: '90-1',
    directed: true,
    name: 'Depend',
    sourceToTarget: 'is required for',
    targetToSource: 'depends on'
  },
  {
    id: '90-7',
    directed: true,
    name: 'Subtask',
    sourceToTarget: 'parent for',
    targetToSource: 'subtask of'
  }
]

function issue(idReadable: string, id: string) {
  return { idReadable, id, project: { id: '0-5' } }
}

function serveYouTrack(failParentLink = false) {
  fetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const path = url.pathname
    if (path === '/track/api/issueLinkTypes') {
      return Response.json(linkTypes)
    }
    if (path === '/track/api/issues/APP-3') {
      return Response.json(issue('APP-3', '2-103'))
    }
    if (path === '/track/api/issues/OPS-4') {
      return Response.json(issue('OPS-4', '2-204'))
    }
    if (path === '/track/api/issues/2-103/links/90-1t/issues' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ id: '2-204' })
      return new Response(null, { status: 204 })
    }
    if (path === '/track/api/admin/projects/0-5/customFields') {
      return Response.json([])
    }
    if (path === '/track/api/admin/timeTrackingSettings/workTimeSettings') {
      return Response.json({ minutesADay: 480, daysAWeek: 5 })
    }
    if (path === '/track/api/issues' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        project: { id: '0-5' },
        summary: 'Add regression coverage'
      })
      return Response.json(issue('APP-5', '2-105'))
    }
    if (path === '/track/api/issues/2-103/links/90-7s/issues' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ id: '2-105' })
      return failParentLink
        ? Response.json({ error: 'Link Issue permission required' }, { status: 403 })
        : new Response(null, { status: 204 })
    }
    if (path === '/track/api/issues/APP-5' && !failParentLink) {
      return Response.json(issue('APP-5', '2-105'))
    }
    throw new Error(`Unexpected YouTrack request: ${init?.method ?? 'GET'} ${path}`)
  })
}

describe('YouTrack relationship commands', () => {
  beforeEach(() => {
    fetch.mockReset()
  })

  it('links existing issues using database IDs and the requested inward direction', async () => {
    serveYouTrack()
    await expect(
      linkYouTrackIssuesForAgents(
        { id: 'APP-3', target: 'https://yt.example/track/issue/OPS-4', type: 'depends on' },
        worktrees
      )
    ).resolves.toEqual({ source: 'APP-3', target: 'OPS-4', type: 'depends on' })
  })

  it('creates a child in the parent project and links it in the outward direction', async () => {
    serveYouTrack()
    await expect(
      createYouTrackSubtaskForAgents(
        { parent: { id: 'APP-3' }, summary: 'Add regression coverage' },
        worktrees
      )
    ).resolves.toMatchObject({ issue: { idReadable: 'APP-5' }, parent: 'APP-3' })
  })

  it('identifies the created issue when YouTrack refuses the parent link', async () => {
    serveYouTrack(true)
    await expect(
      createYouTrackSubtaskForAgents(
        { parent: { id: 'APP-3' }, summary: 'Add regression coverage' },
        worktrees
      )
    ).rejects.toThrow('Created APP-5, but could not confirm its link to APP-3.')
  })
})
