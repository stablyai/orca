import { describe, expect, it } from 'vitest'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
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
