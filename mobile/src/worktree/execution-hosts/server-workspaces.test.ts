import { expect, it, vi } from 'vitest'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Worktree } from '../workspace-list/workspace-list-types'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))

import { applyServerWorkspaces } from './server-workspaces'

it('withdraws the cached workspaces of a server that refuses the pairing, not of an offline one', () => {
  const host: MobileRelayHost = {
    hostId: 'runtime:server',
    label: 'Server',
    health: 'disconnected',
    relay: 'unavailable'
  }
  const row: Worktree = {
    worktreeId: 'repo::/srv/app',
    repoId: 'repo',
    repo: 'app',
    branch: 'main',
    displayName: 'app',
    path: '/srv/app',
    hostId: host.hostId,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
  const readAs = (blockedReason?: MobileRelayHost['blockedReason']) =>
    applyServerWorkspaces(
      { hosts: [host], worktrees: [row] },
      { hosts: [{ ...host, blockedReason }], rows: [null], hiddenHostIds: [], writesSeen: 0 }
    ).worktrees

  expect(readAs()).toEqual([row])
  expect(readAs('access-revoked')).toEqual([])
  expect(readAs('server-replaced')).toEqual([])
})
