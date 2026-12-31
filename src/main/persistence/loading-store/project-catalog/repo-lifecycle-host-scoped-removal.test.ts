// Host-scoped removal must spare same-ID records that belong to other hosts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { seedRecordedWslMove } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo, worktreeMeta } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

const HOST = 'runtime:wsl-ubuntu'
// Unscoped removal always spares paired hosts, so only a desktop-owned host shows the difference.
const SSH_HOST = 'ssh:build-box'
const LOCAL_WORKTREE_ID = 'orphan-1::/home/dev/local-checkout'
const HOST_WORKTREE_ID = 'orphan-1::/home/dev/host-checkout'

function chatTab(worktreeId: string): Tab {
  return {
    id: `chat-${worktreeId}`,
    entityId: 'session-1',
    groupId: 'group-1',
    worktreeId,
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function sessionWith(base: WorkspaceSessionState, worktreeId: string): WorkspaceSessionState {
  return { ...base, unifiedTabs: { [worktreeId]: [chatTab(worktreeId)] } }
}

function profile(withLocalRow: boolean, host: ExecutionHostId): string {
  const state = JSON.parse(emptyTerminalSessionProfile())
  return JSON.stringify({
    ...state,
    repos: withLocalRow ? [repo('orphan-1', '/home/dev/local-checkout')] : [],
    worktreeMeta: {
      [LOCAL_WORKTREE_ID]: worktreeMeta('local'),
      [HOST_WORKTREE_ID]: { ...worktreeMeta('host'), hostId: host }
    },
    workspaceSession: sessionWith(state.workspaceSession, LOCAL_WORKTREE_ID),
    workspaceSessionsByHostId: { [host]: sessionWith(state.workspaceSession, HOST_WORKTREE_ID) },
    sparsePresetsByRepo: {
      'orphan-1': [
        {
          id: 'preset-1',
          repoId: 'orphan-1',
          name: 'Preset',
          directories: ['src'],
          createdAt: 1,
          updatedAt: 1
        }
      ]
    },
    retiredWorktreeNamesByRepo: { 'orphan-1': { exhaustedTiers: 0, names: ['otter'] } }
  })
}

const dirs: string[] = []
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function open(withLocalRow = false, host: ExecutionHostId = HOST) {
  // A readable moved-chat record and journal let removal prove the repo was never moved.
  cleanups.push((await seedRecordedWslMove()).cleanup)
  const dir = mkdtempSync(join(tmpdir(), 'orca-host-scoped-removal-'))
  dirs.push(dir)
  return openTopologyStore(dir, profile(withLocalRow, host))
}

describe('removeProjectForHost with an orphaned repo ID', () => {
  it('hostScoped drops only the selected host records', async () => {
    const store = await open()

    store.removeProjectForHost({ id: 'orphan-1', executionHostId: 'local' }, { hostScoped: true })

    expect(store.getWorktreeMeta(LOCAL_WORKTREE_ID)).toBeUndefined()
    expect(store.getWorkspaceSession().unifiedTabs?.[LOCAL_WORKTREE_ID]).toBeUndefined()
    expect(store.getWorktreeMeta(HOST_WORKTREE_ID)?.displayName).toBe('host')
    expect(store.getWorkspaceSession(HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
  })

  it('without the option keeps removing the repo ID on every host this desktop owns', async () => {
    const store = await open(true, SSH_HOST)

    store.removeProjectForHost({ id: 'orphan-1', executionHostId: 'local' })

    expect(store.getWorktreeMeta(HOST_WORKTREE_ID)).toBeUndefined()
    expect(store.getWorkspaceSession(SSH_HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toBeUndefined()
  })

  it('hostScoped also spares other hosts when the selected host row is present', async () => {
    const store = await open(true, SSH_HOST)

    store.removeProjectForHost({ id: 'orphan-1', executionHostId: 'local' }, { hostScoped: true })

    expect(store.getRepos()).toEqual([])
    expect(store.getWorktreeMeta(LOCAL_WORKTREE_ID)).toBeUndefined()
    expect(store.getWorktreeMeta(HOST_WORKTREE_ID)?.displayName).toBe('host')
    expect(store.getWorkspaceSession(SSH_HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
  })

  it('hostScoped preserves shared repo-ID identity state when the desktop catalog has no owner', async () => {
    const store = await open()

    store.removeProjectForHost({ id: 'orphan-1', executionHostId: 'local' }, { hostScoped: true })

    expect(store.parts.sparsePresets.getSparsePresets('orphan-1')).toEqual([
      {
        id: 'preset-1',
        repoId: 'orphan-1',
        name: 'Preset',
        directories: ['src'],
        createdAt: 1,
        updatedAt: 1
      }
    ])
    expect(store.getRetiredWorktreeNameRegistry('orphan-1')).toEqual({
      exhaustedTiers: 0,
      names: ['otter']
    })
  })
})
