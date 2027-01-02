import { describe, expect, it, vi } from 'vitest'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { ServedProjectSections } from '#shared/sidebar-list/catalog/project-section-catalog-schema'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))

import { applyServerWorkspaces, NO_SERVER_WORKSPACES } from '../execution-hosts/server-workspaces'
import { retainOfflineRelayedProjectSections } from './project-section-catalog'
import type { Worktree } from '../workspace-list/workspace-list-types'

const OFFLINE_HOST_ID = 'runtime:env-offline' as const
const ONLINE_HOST_ID = 'runtime:env-online' as const

function makeHost(overrides: Partial<MobileRelayHost> = {}): MobileRelayHost {
  return {
    hostId: OFFLINE_HOST_ID,
    label: 'Offline Mac',
    health: 'disconnected',
    relay: 'unavailable',
    ...overrides
  }
}

function makeGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'group-1',
    name: 'offline-mac',
    parentPath: '/Users/dev/workspace',
    connectionId: null,
    executionHostId: OFFLINE_HOST_ID,
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: 'repo-remote::/Users/dev/workspace/app',
    repoId: 'repo-remote',
    repo: 'app',
    branch: 'main',
    displayName: 'app',
    path: '/Users/dev/workspace/app',
    hostId: OFFLINE_HOST_ID,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}

describe('retainOfflineRelayedProjectSections', () => {
  const localRepo = {
    id: 'repo-local',
    displayName: 'local-app',
    path: 'D:/work/local-app',
    executionHostId: 'local' as const,
    projectGroupId: 'group-local'
  }
  const localGroup = makeGroup({
    id: 'group-local',
    name: 'local-desktop',
    executionHostId: 'local'
  })
  const remoteRepo = {
    id: 'repo-remote',
    displayName: 'remote-app',
    path: '/Users/dev/workspace/remote-app',
    executionHostId: OFFLINE_HOST_ID,
    projectGroupId: 'group-remote'
  }
  const remoteGroup = makeGroup({
    id: 'group-remote',
    name: 'offline-mac',
    executionHostId: OFFLINE_HOST_ID
  })
  const remoteSetup = {
    id: 'setup-remote',
    projectId: 'proj-remote',
    hostId: OFFLINE_HOST_ID,
    repoId: 'repo-remote',
    path: '/Users/dev/workspace/remote-app',
    displayName: 'remote-app',
    setupMethod: 'legacy-repo' as const,
    executionHostId: OFFLINE_HOST_ID
  }
  const previous: ServedProjectSections = {
    repos: [localRepo, remoteRepo],
    projects: [{ id: 'proj-remote', displayName: 'remote-app' }],
    setups: [remoteSetup],
    projectOrderBy: 'manual',
    projectGroups: [localGroup, remoteGroup]
  }
  const freshWithoutRemote: ServedProjectSections = {
    repos: [localRepo],
    projects: [],
    setups: [],
    projectOrderBy: 'manual',
    projectGroups: [localGroup]
  }

  it('retains cached repos, project groups, and setups for an offline relayed server omitted after desktop restart', () => {
    const merged = retainOfflineRelayedProjectSections(freshWithoutRemote, previous, [makeHost()])

    expect(merged?.repos.map((r) => r.id)).toEqual(['repo-local', 'repo-remote'])
    expect(merged?.projectGroups?.map((g) => g.id)).toEqual(['group-local', 'group-remote'])
    expect(merged?.setups.map((s) => s.id)).toEqual(['setup-remote'])
    expect(merged?.projects.map((p) => p.id)).toEqual(['proj-remote'])
  })

  it('uses the fresh reply when the relayed server is online (ready), removed, or pairing-refused', () => {
    // Online: deletions on the server must take effect immediately.
    const whenOnline = retainOfflineRelayedProjectSections(freshWithoutRemote, previous, [
      makeHost({ health: 'available', relay: 'ready' })
    ])
    expect(whenOnline).toBe(freshWithoutRemote)

    // Removed from desktop: only another server remains listed.
    const whenRemoved = retainOfflineRelayedProjectSections(freshWithoutRemote, previous, [
      makeHost({ hostId: ONLINE_HOST_ID, health: 'available', relay: 'ready' })
    ])
    expect(whenRemoved).toBe(freshWithoutRemote)

    // Pairing revoked or server replaced: must withdraw cached facts.
    for (const blockedReason of ['access-revoked', 'server-replaced'] as const) {
      const whenRefused = retainOfflineRelayedProjectSections(freshWithoutRemote, previous, [
        makeHost({ health: 'blocked', relay: 'unavailable', blockedReason })
      ])
      expect(whenRefused).toBe(freshWithoutRemote)
    }
  })

  it('keeps fresh entries authoritative when desktop partially hydrated an offline server', () => {
    const updatedRemoteRepo = { ...remoteRepo, displayName: 'remote-app-renamed' }
    const freshPartial: ServedProjectSections = {
      repos: [localRepo, updatedRemoteRepo],
      projects: [],
      setups: [],
      projectOrderBy: 'manual',
      projectGroups: [localGroup]
    }
    const merged = retainOfflineRelayedProjectSections(freshPartial, previous, [makeHost()])

    expect(merged?.repos).toEqual([localRepo, updatedRemoteRepo])
    expect(merged?.projectGroups?.map((g) => g.id)).toEqual(['group-local', 'group-remote'])
  })
})

describe('applyServerWorkspaces pairing refusal withdrawal', () => {
  it('keeps cached rows while a relayed server is offline, but drops them when its pairing is revoked or replaced', () => {
    const row = makeWorktree()
    const onlineHost = makeHost({ health: 'available', relay: 'ready', sleepAwareEmptyChats: true })
    const initial = applyServerWorkspaces(NO_SERVER_WORKSPACES, {
      hosts: [onlineHost],
      rows: [[row]],
      hiddenHostIds: [],
      writesSeen: 1
    })
    expect(initial.worktrees).toHaveLength(1)

    // Offline outage: rows stay cached (without empty chats).
    const offline = applyServerWorkspaces(initial, {
      hosts: [makeHost({ health: 'disconnected', relay: 'unavailable' })],
      rows: [null],
      hiddenHostIds: [],
      writesSeen: 2
    })
    expect(offline.worktrees).toHaveLength(1)

    // Pairing revoked or replaced: cached rows must be withdrawn immediately.
    for (const blockedReason of ['access-revoked', 'server-replaced'] as const) {
      const refused = applyServerWorkspaces(offline, {
        hosts: [makeHost({ health: 'blocked', relay: 'unavailable', blockedReason })],
        rows: [null],
        hiddenHostIds: [],
        writesSeen: 3
      })
      expect(refused.worktrees).toEqual([])
    }
  })
})
