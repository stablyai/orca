import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('./shortcut-api-request', () => ({
  shortcutGet: get,
  ShortcutApiError: class extends Error {
    constructor(readonly status: number) {
      super(String(status))
    }
  }
}))
vi.mock('./shortcut-api-token-store', () => ({
  hasShortcutApiToken: async () => true,
  readShortcutApiToken: async () => 'mock-token',
  saveShortcutApiToken: vi.fn(),
  clearShortcutApiToken: vi.fn()
}))

import { ShortcutApiError } from './shortcut-api-request'
import { disconnectShortcut, getShortcutStoryPreview } from './shortcut-story-preview'

const story = {
  id: 123,
  name: 'Fix login',
  app_url: 'https://app.shortcut.com/acme/story/123/fix-login',
  story_type: 'bug',
  blocked: true,
  workflow_state_id: 5,
  owner_ids: ['m1'],
  epic_id: 9,
  labels: [{ name: 'auth' }],
  estimate: 3,
  tasks: [{ complete: true }, { complete: false }],
  pull_requests: [
    { title: 'Fix', url: 'https://github.test/pr/4', number: 4, merged: true },
    { title: 'Retry', url: 'https://github.test/pr/9', number: 9, closed: true }
  ],
  branches: [
    { pull_requests: [{ title: 'Fix', url: 'https://github.test/pr/4', number: 4, merged: true }] },
    { pull_requests: [{ title: 'Add test', url: 'https://github.test/pr/11', number: 11 }] }
  ],
  comments: [
    { author_id: 'm1', text: 'old', created_at: '2026-01-01T00:00:00Z' },
    {
      author_id: 'm1',
      text: '## Evidence\n\n- **Go-live:** see [the PR](https://x.test/1) and `code`',
      created_at: '2026-02-01T00:00:00Z'
    },
    { author_id: 'm1', text: 'gone', created_at: '2026-03-01T00:00:00Z', deleted: true }
  ]
}

const RESPONSES: Record<string, unknown> = {
  '/api/v3/stories/123': story,
  '/api/v3/members': [{ id: 'm1', profile: { name: 'Ada' } }],
  '/api/v3/workflows': [{ states: [{ id: 5, name: 'In Review', type: 'started' }] }],
  '/api/v3/epics/9': { name: 'Auth revamp' }
}

function respond(path: string): unknown {
  if (path in RESPONSES) {
    return RESPONSES[path]
  }
  throw new ShortcutApiError(404)
}

describe('getShortcutStoryPreview', () => {
  beforeEach(() => {
    get.mockReset()
    get.mockImplementation(async (_token: string, path: string) => respond(path))
  })

  it('maps the full story status', async () => {
    const result = await getShortcutStoryPreview({ storyId: 123, workspaceSlug: 'acme' })
    expect(result).toEqual({
      kind: 'story',
      story: {
        id: 123,
        title: 'Fix login',
        url: 'https://app.shortcut.com/acme/story/123/fix-login',
        workspaceSlug: 'acme',
        storyType: 'bug',
        stateName: 'In Review',
        stateCategory: 'started',
        archived: false,
        blocked: true,
        owners: ['Ada'],
        epicName: 'Auth revamp',
        labels: ['auth'],
        estimate: 3,
        tasks: { done: 1, total: 2 },
        pullRequests: [
          { title: 'Fix', url: 'https://github.test/pr/4', number: 4, state: 'merged' },
          { title: 'Retry', url: 'https://github.test/pr/9', number: 9, state: 'closed' },
          { title: 'Add test', url: 'https://github.test/pr/11', number: 11, state: 'open' }
        ],
        lastComment: {
          author: 'Ada',
          text: 'Evidence Go-live: see the PR and code',
          createdAt: '2026-02-01T00:00:00Z'
        }
      }
    })
  })

  it('does not show a story from another workspace under a link that names a different one', async () => {
    const result = await getShortcutStoryPreview({ storyId: 123, workspaceSlug: 'other' })
    expect(result).toEqual({ kind: 'other-workspace' })
  })

  it('reports a missing story and a rejected token', async () => {
    get.mockRejectedValueOnce(new ShortcutApiError(404))
    expect(await getShortcutStoryPreview({ storyId: 1, workspaceSlug: 'acme' })).toEqual({
      kind: 'not-found'
    })
    get.mockRejectedValueOnce(new ShortcutApiError(401))
    expect(await getShortcutStoryPreview({ storyId: 1, workspaceSlug: 'acme' })).toEqual({
      kind: 'auth-failed'
    })
  })

  it('shows a backlog state as not started', async () => {
    await disconnectShortcut()
    get.mockImplementation(async (_token: string, path: string) =>
      path === '/api/v3/workflows'
        ? [{ states: [{ id: 5, name: 'Triage', type: 'backlog' }] }]
        : respond(path)
    )
    const result = await getShortcutStoryPreview({ storyId: 123, workspaceSlug: 'acme' })
    expect(result).toMatchObject({
      kind: 'story',
      story: { stateName: 'Triage', stateCategory: 'unstarted' }
    })
  })
})
