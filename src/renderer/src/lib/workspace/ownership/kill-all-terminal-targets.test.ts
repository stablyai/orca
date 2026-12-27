// The saved session a restored tab came from decides whether its PTY id can be this computer's (#38135).
import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../persistence/workspace-session-host-hydration'
import { snapshotKillAllTerminalSurfaceIds } from './kill-all-terminal-targets'

const SERVER: ExecutionHostId = 'runtime:env-server'
const WORKSPACE = `${TEST_REPO.id}::/work/app`

function saved(tabId: string, ptyId: string): Partial<WorkspaceSessionState> {
  return {
    tabsByWorktree: { [WORKSPACE]: [makeTab({ id: tabId, worktreeId: WORKSPACE, ptyId })] },
    // An SSH tab reconnects from this record rather than its row.
    remoteSessionIdsByTabId: ptyId.startsWith('ssh:') ? { [tabId]: ptyId } : {}
  }
}

// The server listed the workspace, but saved no tabs for it.
const VISITED: Partial<WorkspaceSessionState> = { lastVisitedAtByWorktreeId: { [WORKSPACE]: 1 } }

const SLEEPING_AGENT: Partial<WorkspaceSessionState> = {
  sleepingAgentSessionsByPaneKey: {
    'asleep:leaf': {
      paneKey: 'asleep:leaf',
      tabId: 'asleep',
      worktreeId: WORKSPACE,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session' },
      prompt: '',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1
    }
  }
}

it.each<{
  name: string
  hosts: ExecutionHostId[]
  partitions: Partial<Record<ExecutionHostId, Partial<WorkspaceSessionState>>>
  closes: string[]
}>([
  {
    name: "a server's local PTY",
    hosts: [SERVER],
    partitions: { [SERVER]: saved('server-tab', 'daemon-pty-7') },
    closes: ['opened-here']
  },
  {
    name: "a server's SSH PTY, in a workspace this computer lists too",
    hosts: ['local', SERVER],
    partitions: { [SERVER]: saved('server-tab', 'ssh:devbox@@pty-7') },
    closes: ['opened-here']
  },
  {
    name: "this computer's tab beside the server's sleeping agent",
    hosts: ['local', SERVER],
    partitions: {
      local: saved('own-tab', 'pty-own'),
      [SERVER]: { ...saved('server-tab', 'daemon-pty-7'), ...SLEEPING_AGENT }
    },
    closes: ['opened-here', 'own-tab']
  },
  {
    name: "a direct SSH tab in a workspace the server's session names without tabs",
    hosts: ['ssh:devbox', SERVER],
    partitions: { 'ssh:devbox': saved('ssh-tab', 'ssh:devbox@@pty-1'), [SERVER]: VISITED },
    closes: ['opened-here', 'ssh-tab']
  }
])('after a restart, targets only tabs saved or opened here: $name', async (row) => {
  const store = createTestStore()
  seedStore(store, {
    repos: row.hosts.map((executionHostId) => ({ ...TEST_REPO, executionHostId })),
    worktreesByRepo: {
      [TEST_REPO.id]: row.hosts.map((hostId) =>
        makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id, hostId })
      )
    }
  })
  const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
    {
      get: async (hostId = 'local') => ({
        ...getDefaultWorkspaceSession(),
        ...row.partitions[hostId]
      }),
      listHostIds: async () => row.hosts
    },
    store.getState().repos,
    [SERVER]
  )
  store.getState().hydrateWorkspaceSession(read.session, read)
  await store.getState().reconnectPersistedTerminals()
  store.getState().createTab(WORKSPACE, undefined, undefined, { id: 'opened-here' })
  store.getState().updateTabPtyId('opened-here', 'pty-new')

  expect(snapshotKillAllTerminalSurfaceIds(store.getState()).toSorted()).toEqual(row.closes)
})
