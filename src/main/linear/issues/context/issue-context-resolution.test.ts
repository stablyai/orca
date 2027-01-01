import { expect, it, vi } from 'vitest'
import type { LinearWorkspace } from '#shared/linear/workspace-types'

type Reply = 'issue' | 'none' | 'fail'

const state: { workspaces: LinearWorkspace[]; replies: Map<string, Reply> } = vi.hoisted(() => ({
  workspaces: [],
  replies: new Map<string, Reply>()
}))

vi.mock('../../accounts/linear-account-client', () => ({
  getStatus: async () => ({ workspaces: state.workspaces }),
  getClients: async (workspaceId?: string) =>
    state.workspaces
      .filter((workspace) => !workspaceId || workspaceId === 'all' || workspace.id === workspaceId)
      .map((workspace) => ({
        workspace,
        client: {},
        credential: {}
      })),
  getPublicFileUrlClient: (entry: { workspace: LinearWorkspace }) => ({
    client: {
      rawRequest: async () => {
        const reply = state.replies.get(entry.workspace.id) ?? 'none'
        if (reply === 'fail') {
          throw new Error('429 Too Many Requests: rate limit exceeded')
        }
        return {
          data: {
            issue:
              reply === 'issue'
                ? {
                    id: 'issue-1',
                    identifier: 'ENG-123',
                    title: 'Title',
                    url: 'https://linear.app/acme/issue/ENG-123/title'
                  }
                : null
          }
        }
      }
    }
  }),
  isAuthError: () => false
}))

import { resolveIssue } from './issue-context-resolution'

const ACME: LinearWorkspace = {
  id: 'ws-acme',
  organizationId: 'org-acme',
  organizationName: 'Acme',
  organizationUrlKey: 'acme',
  displayName: 'Alex',
  email: 'alex@acme.test'
}
const BETA: LinearWorkspace = {
  id: 'ws-beta',
  organizationId: 'org-beta',
  organizationName: 'Beta',
  organizationUrlKey: 'beta',
  displayName: 'Alex',
  email: 'alex@beta.test'
}

function seed(replies: Record<string, Reply>): void {
  state.workspaces = [ACME, BETA]
  state.replies = new Map(Object.entries(replies))
}

it('does not treat the single match as unique when another workspace failed to answer', async () => {
  seed({ 'ws-acme': 'fail', 'ws-beta': 'issue' })

  await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({
    code: 'linear_partial',
    message: expect.stringContaining('found in Beta')
  })
})

it('resolves an unscoped issue when every connected workspace answered', async () => {
  seed({ 'ws-acme': 'none', 'ws-beta': 'issue' })

  const resolved = await resolveIssue('ENG-123', {})

  expect(resolved.workspace.id).toBe('ws-beta')
  expect(resolved.issue.identifier).toBe('ENG-123')
})

it('keeps an explicit workspace selection independent of the other workspaces', async () => {
  seed({ 'ws-acme': 'fail', 'ws-beta': 'issue' })

  const resolved = await resolveIssue('ENG-123', { workspaceId: 'ws-beta' })

  expect(resolved.workspace.id).toBe('ws-beta')
})

it('reports the failed read instead of "not found" when no workspace matched', async () => {
  seed({ 'ws-acme': 'fail', 'ws-beta': 'none' })

  await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({
    code: 'linear_rate_limited'
  })
})

it('reports "not found" when every workspace answered without a match', async () => {
  seed({ 'ws-acme': 'none', 'ws-beta': 'none' })

  await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({
    code: 'linear_issue_not_found'
  })
})
