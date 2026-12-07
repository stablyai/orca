import { describe, expect, it, vi } from 'vitest'
import { parseLinearCustomViewInput } from '../../shared/linear/links'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { LINEAR_VIEW_HANDLERS } from './linear-views'
import {
  formatLinearViewIssues,
  formatLinearViewList,
  formatLinearViewProjects,
  formatLinearViewShow
} from './linear-view-format'

const VIEW_UUID = '923e0ba3-43e8-4c3e-ba7c-086dbdc554ce'

function createClientMock(
  responder: (method: string, params?: Record<string, unknown>) => unknown
): RuntimeClient {
  return {
    isRemote: false,
    call: vi.fn(async (method: string, params?: Record<string, unknown>) => ({
      id: 'req-1',
      ok: true,
      result: responder(method, params)
    }))
  } as unknown as RuntimeClient
}

const SINGLE_LEGACY_STATUS = {
  connected: true,
  viewer: { displayName: 'neil', email: null, organizationName: 'Saved Linear workspace' },
  workspaces: [
    {
      id: 'legacy',
      organizationId: 'org-1',
      organizationName: 'Saved Linear workspace',
      displayName: 'neil',
      email: null,
      isLegacy: true
    }
  ]
}

describe('parseLinearCustomViewInput', () => {
  it('parses UUIDs, slugs, standard, sub-path, and team-scoped Linear view URLs', () => {
    expect(parseLinearCustomViewInput(VIEW_UUID)).toEqual({ viewIdOrSlug: VIEW_UUID })
    expect(parseLinearCustomViewInput('release-blocking-issues-b2d9e46c90d1')).toEqual({
      viewIdOrSlug: 'release-blocking-issues-b2d9e46c90d1'
    })
    expect(
      parseLinearCustomViewInput(`https://linear.app/stably/view/${VIEW_UUID}?noRedirect=1`)
    ).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'stably'
    })
    expect(
      parseLinearCustomViewInput(
        'https://linear.app/stably/view/release-blocking-issues-b2d9e46c90d1/issues'
      )
    ).toEqual({
      viewIdOrSlug: 'release-blocking-issues-b2d9e46c90d1',
      organizationUrlKey: 'stably'
    })
    expect(
      parseLinearCustomViewInput(`https://linear.app/stably/team/STA/view/${VIEW_UUID}/projects`)
    ).toEqual({
      viewIdOrSlug: VIEW_UUID,
      organizationUrlKey: 'stably'
    })
  })

  it('rejects non-linear hosts, issue URLs, credentials, and non-http protocols', () => {
    expect(parseLinearCustomViewInput('')).toBeNull()
    expect(parseLinearCustomViewInput(`https://evil.com/stably/view/${VIEW_UUID}`)).toBeNull()
    expect(parseLinearCustomViewInput('https://linear.app/stably/issue/STA-1')).toBeNull()
    expect(parseLinearCustomViewInput(`file://linear.app/stably/view/${VIEW_UUID}`)).toBeNull()
    expect(
      parseLinearCustomViewInput(`https://user:pass@linear.app/stably/view/${VIEW_UUID}`)
    ).toBeNull()
  })
})

describe('LINEAR_VIEW_HANDLERS', () => {
  it('lists both issue and project views by default, sorted by updatedAt desc', async () => {
    const client = createClientMock((method, params) => {
      if (method === 'linear.status') {
        return {
          connected: true,
          selectedWorkspaceId: 'ws-1',
          viewer: { displayName: 'neil', email: null, organizationName: 'Stably' },
          workspaces: [
            {
              id: 'ws-1',
              organizationId: 'org-1',
              organizationName: 'Stably',
              organizationUrlKey: 'stably',
              displayName: 'neil',
              email: null
            }
          ]
        }
      }
      if (method === 'linear.listCustomViews' && params?.model === 'issue') {
        return {
          items: [
            {
              id: VIEW_UUID,
              name: 'Release Scan',
              model: 'issue',
              workspaceId: 'ws-1',
              updatedAt: '2026-12-06T12:00:00Z'
            }
          ],
          hasMore: false
        }
      }
      if (method === 'linear.listCustomViews' && params?.model === 'project') {
        return {
          items: [
            {
              id: '11111111-1111-1111-1111-111111111111',
              name: 'Roadmap Views',
              model: 'project',
              workspaceId: 'ws-1',
              updatedAt: '2026-12-07T00:00:00Z'
            }
          ],
          hasMore: false
        }
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await LINEAR_VIEW_HANDLERS['linear view list']({
        flags: new Map(),
        client,
        cwd: '/tmp',
        json: true
      })
      const printed = JSON.parse(String(log.mock.calls[0]?.[0] ?? ''))
      expect(printed.result.views.map((v: { name: string }) => v.name)).toEqual([
        'Roadmap Views',
        'Release Scan'
      ])
      expect(printed.result.meta.workspaceId).toBe('ws-1')
      expect(printed.result.truncated).toBe(false)
    } finally {
      log.mockRestore()
    }
  })

  it('fails with linear_not_connected on view list when Linear is disconnected', async () => {
    const client = createClientMock((method) => {
      if (method === 'linear.status') {
        return { connected: false, viewer: null, workspaces: [] }
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    await expect(
      LINEAR_VIEW_HANDLERS['linear view list']({
        flags: new Map(),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({ code: 'linear_not_connected' })
  })

  it('fails with linear_invalid_workspace on unknown explicit --workspace', async () => {
    const client = createClientMock((method) => {
      if (method === 'linear.status') {
        return SINGLE_LEGACY_STATUS
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    await expect(
      LINEAR_VIEW_HANDLERS['linear view issues']({
        flags: new Map<string, string | boolean>([
          ['id', VIEW_UUID],
          ['workspace', 'bogus-ws']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({ code: 'linear_invalid_workspace' })
  })

  it('resolves workspace from view URL and lists issues with priorityLabel', async () => {
    const client = createClientMock((method, params) => {
      if (method === 'linear.status') {
        return {
          connected: true,
          viewer: { displayName: 'neil', email: null, organizationName: 'Stably' },
          workspaces: [
            {
              id: 'ws-other',
              organizationId: 'org-2',
              organizationName: 'Other',
              organizationUrlKey: 'other',
              displayName: 'neil',
              email: null
            },
            {
              id: 'ws-stably',
              organizationId: 'org-1',
              organizationName: 'Stably',
              organizationUrlKey: 'stably',
              displayName: 'neil',
              email: null
            }
          ]
        }
      }
      if (method === 'linear.listCustomViewIssues') {
        expect(params).toEqual({
          viewId: VIEW_UUID,
          limit: 50,
          workspaceId: 'ws-stably'
        })
        return {
          items: [
            {
              id: 'issue-1',
              identifier: 'STA-1',
              title: 'Fix custom views',
              url: 'https://linear.app/stably/issue/STA-1',
              state: { name: 'Todo', type: 'unstarted', color: '#ccc' },
              team: { id: 't1', name: 'Stably', key: 'STA' },
              labels: [],
              priority: 1,
              updatedAt: '2026-12-06T00:00:00Z'
            }
          ],
          hasMore: false
        }
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await LINEAR_VIEW_HANDLERS['linear view issues']({
        flags: new Map<string, string | boolean>([
          ['id', `https://linear.app/stably/view/${VIEW_UUID}`],
          ['limit', '50']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const printed = JSON.parse(String(log.mock.calls[0]?.[0] ?? ''))
      expect(printed.result.viewId).toBe(VIEW_UUID)
      expect(printed.result.workspaceId).toBe('ws-stably')
      expect(printed.result.issues[0].priorityLabel).toBe('urgent')
    } finally {
      log.mockRestore()
    }
  })

  it('resolves slugged custom view URLs via listCustomViews and avoids redundant getCustomView on show', async () => {
    const client = createClientMock((method) => {
      if (method === 'linear.status') {
        return SINGLE_LEGACY_STATUS
      }
      if (method === 'linear.listCustomViews') {
        return {
          items: [
            {
              id: VIEW_UUID,
              slugId: 'b2d9e46c90d1',
              name: 'Release-blocking issues',
              model: 'issue',
              workspaceId: 'legacy'
            }
          ]
        }
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await LINEAR_VIEW_HANDLERS['linear view show']({
        flags: new Map<string, string | boolean>([
          ['id', 'https://linear.app/stably/view/release-blocking-issues-b2d9e46c90d1']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const printed = JSON.parse(String(log.mock.calls[0]?.[0] ?? ''))
      expect(printed.result.view.id).toBe(VIEW_UUID)
    } finally {
      log.mockRestore()
    }
  })

  it('auto-detects project views in view show when --model is omitted', async () => {
    const client = createClientMock((method, params) => {
      if (method === 'linear.status') {
        return SINGLE_LEGACY_STATUS
      }
      if (method === 'linear.getCustomView') {
        if (params?.model === 'issue') {
          return null
        }
        return {
          id: VIEW_UUID,
          name: 'Q4 Projects',
          model: 'project',
          workspaceId: 'legacy'
        }
      }
      throw new Error(`Unexpected call: ${method}`)
    })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await LINEAR_VIEW_HANDLERS['linear view show']({
        flags: new Map<string, string | boolean>([
          ['id', VIEW_UUID],
          ['workspace', 'legacy']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const printed = JSON.parse(String(log.mock.calls[0]?.[0] ?? ''))
      expect(printed.result.view.model).toBe('project')
      expect(printed.result.view.name).toBe('Q4 Projects')
    } finally {
      log.mockRestore()
    }
  })

  it('rejects --workspace all for single-view commands', async () => {
    const client = createClientMock(() => {
      throw new Error('Should not call RPC')
    })

    await expect(
      LINEAR_VIEW_HANDLERS['linear view issues']({
        flags: new Map<string, string | boolean>([
          ['id', VIEW_UUID],
          ['workspace', 'all']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toThrow(RuntimeClientError)
  })
})

describe('linear view formatters', () => {
  it('formats view list, show, issues, and projects cleanly', () => {
    expect(
      formatLinearViewList({
        views: [
          { id: VIEW_UUID, name: 'Release Scan', model: 'issue', team: { id: 't', key: 'STA' } }
        ],
        truncated: false,
        meta: {
          model: 'all',
          limit: 50,
          returned: 1,
          hasMore: false,
          workspaceId: 'legacy',
          partial: false,
          workspaceErrors: []
        }
      })
    ).toContain('Release Scan')

    const shown = formatLinearViewShow({
      view: {
        id: VIEW_UUID,
        name: 'Release Scan',
        model: 'issue',
        url: `https://linear.app/stably/view/${VIEW_UUID}`,
        team: { id: 't', key: 'STA' },
        shared: true
      }
    })
    expect(shown).toContain('Shared: yes')
    expect(shown).toContain('Team: STA')
    expect(shown).not.toContain('STA ()')

    expect(
      formatLinearViewIssues({
        viewId: VIEW_UUID,
        workspaceId: 'legacy',
        issues: [],
        truncated: false,
        meta: {
          limit: 216,
          returned: 0,
          hasMore: false,
          workspaceId: 'legacy',
          partial: false,
          workspaceErrors: []
        }
      })
    ).toBe('No Linear issues found in custom view.')

    expect(
      formatLinearViewProjects({
        viewId: VIEW_UUID,
        workspaceId: 'legacy',
        projects: [],
        truncated: false,
        meta: {
          limit: 50,
          returned: 0,
          hasMore: false,
          workspaceId: 'legacy',
          partial: false,
          workspaceErrors: []
        }
      })
    ).toBe('No Linear projects found in custom view.')
  })
})
