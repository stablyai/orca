import { describe, expect, it } from 'vitest'
import { stampServerWorktreeRows } from './server-worktree-fetch'

describe('stampServerWorktreeRows', () => {
  it('rewrites server-relative agent homeHostId onto the relayed runtime host while keeping remote runtime homeHostIds', () => {
    const stamped = stampServerWorktreeRows('orca-ha', [
      {
        worktreeId: 'folder:47ce661d',
        hostId: 'local',
        agents: [
          {
            paneKey: 'chat:ff87821d',
            homeWorktreeId: 'folder:47ce661d',
            homeHostId: 'local'
          },
          {
            paneKey: 'tab:ssh-worker',
            homeWorktreeId: 'repo::/ssh',
            homeHostId: 'ssh:box'
          },
          {
            paneKey: 'tab:other-runtime',
            homeWorktreeId: 'repo::/other',
            homeHostId: 'runtime:other-server'
          }
        ]
      }
    ])

    expect(stamped).toEqual([
      {
        worktreeId: 'folder:47ce661d',
        hostId: 'runtime:orca-ha',
        agents: [
          {
            paneKey: 'chat:ff87821d',
            homeWorktreeId: 'folder:47ce661d',
            homeHostId: 'runtime:orca-ha'
          },
          {
            paneKey: 'tab:ssh-worker',
            homeWorktreeId: 'repo::/ssh',
            homeHostId: 'runtime:orca-ha'
          },
          {
            paneKey: 'tab:other-runtime',
            homeWorktreeId: 'repo::/other',
            homeHostId: 'runtime:other-server'
          }
        ]
      }
    ])
  })
})
