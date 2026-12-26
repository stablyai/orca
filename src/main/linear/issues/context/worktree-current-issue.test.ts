import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import { getConnectedWorkspaces } from './issue-context-resolution'
import { resolveLegacyLinearLinkWorkspace } from './worktree-current-issue'

vi.mock('./issue-context-resolution', () => ({
  getConnectedWorkspaces: vi.fn()
}))

const WORKSPACES: LinearWorkspace[] = [
  {
    id: 'ws-acme',
    organizationId: 'org-acme',
    organizationName: 'Acme',
    organizationUrlKey: 'acme',
    displayName: 'Alex',
    email: 'alex@acme.test'
  }
]

afterEach(() => {
  vi.clearAllMocks()
})

describe('resolveLegacyLinearLinkWorkspace', () => {
  it('matches connected workspace organizationUrlKey case-insensitively', async () => {
    vi.mocked(getConnectedWorkspaces).mockResolvedValue(WORKSPACES)

    await expect(
      resolveLegacyLinearLinkWorkspace('https://linear.app/Acme/issue/ENG-123')
    ).resolves.toEqual({
      workspaceId: 'ws-acme',
      organizationUrlKey: 'Acme'
    })
    await expect(resolveLegacyLinearLinkWorkspace('ENG-123', 'ACME')).resolves.toEqual({
      workspaceId: 'ws-acme',
      organizationUrlKey: 'ACME'
    })
  })
})
