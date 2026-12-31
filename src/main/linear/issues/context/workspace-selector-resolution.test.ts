import { describe, expect, it, vi } from 'vitest'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import { LinearError, RateLimitedLinearError } from '../../requests/linear-graphql-errors'
import type { RawIssueResponse } from './issue-context-graphql'
import { resolveIssue } from './issue-context-resolution'
import {
  assertResolvedIssueMatchesOrganization,
  resolveWorkspaceSelector
} from './workspace-selector-resolution'

const WORKSPACES: LinearWorkspace[] = [
  {
    id: 'ws-acme',
    organizationId: 'org-acme',
    organizationName: 'Acme',
    organizationUrlKey: 'acme',
    displayName: 'Alex',
    email: 'alex@acme.test'
  },
  {
    id: 'ws-beta',
    organizationId: 'org-beta',
    organizationName: 'Beta',
    organizationUrlKey: 'BetaOrg',
    displayName: 'Alex',
    email: 'alex@beta.test'
  }
]

const LEGACY_WORKSPACE: LinearWorkspace = {
  id: 'ws-legacy',
  organizationId: 'ws-legacy',
  organizationName: 'Saved Linear workspace',
  displayName: 'Linear API key',
  email: null
}

const BLANK_ORG_WORKSPACE: LinearWorkspace = {
  ...LEGACY_WORKSPACE,
  id: 'ws-blank',
  organizationUrlKey: '   '
}

const WORKSPACES_WITH_LEGACY: LinearWorkspace[] = [
  ...WORKSPACES,
  LEGACY_WORKSPACE,
  BLANK_ORG_WORKSPACE
]

const BETA_ISSUE = {
  id: '923e0ba3-43e8-4c3e-ba7c-086dbdc554ce',
  identifier: 'ENG-123',
  title: 'Beta issue',
  url: 'https://linear.app/BetaOrg/issue/ENG-123'
}
const acmeClients = vi.fn(() => [{ workspace: WORKSPACES[0] }])
const acmeRequest = vi.fn<() => Promise<{ data: RawIssueResponse }>>()

vi.mock('../../accounts/linear-account-client', () => ({
  getStatus: async () => ({ workspaces: WORKSPACES }),
  getClients: async (id: string) =>
    id === 'ws-acme' ? acmeClients() : [{ workspace: WORKSPACES[1] }],
  getPublicFileUrlClient: ({ workspace }: { workspace: LinearWorkspace }) => ({
    client: {
      rawRequest:
        workspace.id === 'ws-acme' ? acmeRequest : async () => ({ data: { issue: BETA_ISSUE } })
    }
  }),
  isAuthError: () => false
}))

describe('resolveIssue', () => {
  it('rejects an unscoped identifier when Acme is rate limited and Beta matches', async () => {
    acmeRequest.mockRejectedValueOnce(
      new RateLimitedLinearError('Too Many Requests', { status: 429 }, new Headers())
    )
    await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({ code: 'linear_partial' })
  })

  it('rejects an unscoped identifier when the issue field is omitted', async () => {
    acmeRequest.mockResolvedValueOnce({ data: {} })
    await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({ code: 'linear_partial' })
  })

  it('rejects an unscoped identifier when a nested entity is missing in Acme', async () => {
    const message = 'Entity not found: Team'
    acmeRequest.mockRejectedValueOnce(
      new LinearError(message, {
        status: 200,
        errors: [{ message, path: ['issue', 'team'], extensions: { code: 'ENTITY_NOT_FOUND' } }]
      })
    )
    await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({ code: 'linear_partial' })
  })

  it('reports a root issue lookup miss in the selected workspace', async () => {
    const message = 'Entity not found: Issue'
    acmeRequest.mockRejectedValueOnce(
      new LinearError(message, {
        status: 400,
        errors: [{ message, path: ['issue'], extensions: { code: 'INPUT_ERROR' } }]
      })
    )
    await expect(resolveIssue('ENG-123', { workspaceId: 'ws-acme' })).rejects.toMatchObject({
      code: 'linear_issue_not_found'
    })
  })

  it('rejects an unscoped identifier when a listed workspace has no client', async () => {
    acmeClients.mockReturnValueOnce([])
    await expect(resolveIssue('ENG-123', {})).rejects.toMatchObject({ code: 'linear_partial' })
  })
})

describe('resolveWorkspaceSelector', () => {
  it('matches organizationUrlKey case-insensitively across selector and workspace casing', () => {
    expect(resolveWorkspaceSelector({ organizationUrlKey: 'Acme' }, WORKSPACES)?.id).toBe('ws-acme')
    expect(resolveWorkspaceSelector({ organizationUrlKey: 'ACME' }, WORKSPACES)?.id).toBe('ws-acme')
    const beta = resolveWorkspaceSelector({ organizationUrlKey: 'betaorg' }, WORKSPACES)
    expect(beta?.id).toBe('ws-beta')
    const combined = resolveWorkspaceSelector(
      { workspaceId: 'ws-acme', organizationUrlKey: 'Acme' },
      WORKSPACES
    )
    expect(combined?.id).toBe('ws-acme')
  })

  it('still rejects unconnected organizations and mismatched workspace selectors', () => {
    expect(() => resolveWorkspaceSelector({ organizationUrlKey: 'unknown' }, WORKSPACES)).toThrow(
      'Linear organization unknown is not connected.'
    )
    expect(() =>
      resolveWorkspaceSelector({ workspaceId: 'ws-beta', organizationUrlKey: 'Acme' }, WORKSPACES)
    ).toThrow('The issue URL and --workspace do not match.')
    expect(() =>
      resolveWorkspaceSelector(
        { workspaceId: 'ws-beta', organizationUrlKey: 'unknown' },
        WORKSPACES_WITH_LEGACY
      )
    ).toThrow('Linear organization unknown is not connected.')
    expect(() =>
      resolveWorkspaceSelector(
        { workspaceId: 'ws-legacy', organizationUrlKey: 'Acme' },
        WORKSPACES_WITH_LEGACY
      )
    ).toThrow('The issue URL and --workspace do not match.')
    expect(() =>
      resolveWorkspaceSelector({ organizationUrlKey: 'gamma' }, WORKSPACES_WITH_LEGACY)
    ).toThrow('Linear organization gamma is not connected.')
  })

  it('accepts an explicit workspaceId whose organizationUrlKey is missing or blank', () => {
    expect(
      resolveWorkspaceSelector(
        { workspaceId: 'ws-legacy', organizationUrlKey: 'gamma' },
        WORKSPACES_WITH_LEGACY
      )?.id
    ).toBe('ws-legacy')
    expect(
      resolveWorkspaceSelector(
        { workspaceId: 'ws-blank', organizationUrlKey: 'gamma' },
        WORKSPACES_WITH_LEGACY
      )?.id
    ).toBe('ws-blank')
  })

  it('verifies resolved issue URL organization when using a workspace missing organizationUrlKey', () => {
    expect(() =>
      assertResolvedIssueMatchesOrganization(
        { organizationUrlKey: 'gamma' },
        { identifier: 'ENG-42', url: 'https://linear.app/Gamma/issue/ENG-42/title' },
        LEGACY_WORKSPACE
      )
    ).not.toThrow()
    expect(() =>
      assertResolvedIssueMatchesOrganization(
        { organizationUrlKey: 'gamma' },
        { identifier: 'ENG-42', url: 'https://linear.app/delta/issue/ENG-42/title' },
        LEGACY_WORKSPACE
      )
    ).toThrow('The issue URL and --workspace do not match.')
    expect(() =>
      assertResolvedIssueMatchesOrganization(
        { organizationUrlKey: 'gamma' },
        { identifier: 'ENG-42', url: 'https://linear.app/invalid-url' },
        LEGACY_WORKSPACE
      )
    ).toThrow('The issue URL and --workspace do not match.')
    expect(() =>
      assertResolvedIssueMatchesOrganization(
        { organizationUrlKey: 'Acme' },
        { identifier: 'ENG-42', url: 'https://linear.app/invalid-url' },
        WORKSPACES[0]
      )
    ).not.toThrow()
    expect(() =>
      assertResolvedIssueMatchesOrganization(
        { organizationUrlKey: 'gamma' },
        { identifier: 'ENG-42', url: 'https://linear.app/delta/issue/ENG-42/title' },
        WORKSPACES[0]
      )
    ).toThrow('The issue URL and --workspace do not match.')
  })
})
