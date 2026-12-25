import { describe, expect, it } from 'vitest'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import { resolveWorkspaceSelector } from './workspace-selector-resolution'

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
  })
})
