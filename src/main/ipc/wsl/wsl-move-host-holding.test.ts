import { describe, expect, it } from 'vitest'
import { wslMoveHostHolding } from './wsl-move-host-holding'

describe('the WSL host holding the move planner reads', () => {
  it('lists folders only for repositories whose files live on that host', () => {
    const holding = wslMoveHostHolding(
      [
        { id: 'on-host', path: '/home/me/app' },
        { id: 'local-stamp', path: '/home/me/site', executionHostId: 'local' },
        // Checkouts on other machines: the host's commit never compares their folders.
        { id: 'over-ssh', path: '/home/me/api', connectionId: 'ssh-1' },
        { id: 'other-host', path: '/home/me/web', executionHostId: 'runtime:other' }
      ],
      [{ id: 'folder-1' }]
    )
    expect(holding).toEqual({
      repoIds: ['on-host', 'local-stamp', 'over-ssh', 'other-host'],
      folderWorkspaceIds: ['folder-1'],
      highestGeneration: 0,
      repos: [
        { id: 'on-host', path: '/home/me/app' },
        { id: 'local-stamp', path: '/home/me/site' }
      ],
      projectGroupIds: []
    })
  })
})
