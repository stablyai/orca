import { expect, it } from 'vitest'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { buildWorkspaceSessionHostSnapshots } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { DetectedWorktreeListResult } from '../../../../shared/worktree/types'
import { purgeHydratedWorktrees } from '../slices/worktrees/listing/hydrated-worktree-purge'
import { makeWorktree } from '../slices/worktrees/worktree.test-fixture'
import { makeTab } from '../terminals/testing/terminal-tab.test-fixture'
import { createTestStore, seedStore } from '../testing/app-store-test-fixture'
import { reconcileFetchedCatalogWorktreeState } from './repo-catalog-merge'

const HOST = toRuntimeExecutionHostId('env-1')
const KEPT = 'kept::/srv/kept'
const OPENED = 'opened::/srv/opened'

const localRepo: Repo = {
  id: 'kept',
  path: '/srv/kept',
  displayName: 'kept',
  badgeColor: '#000',
  addedAt: 1
}
const serverRepo: Repo = { ...localRepo, id: 'opened', path: '/srv/opened', executionHostId: HOST }
const localWorktree = makeWorktree({ id: KEPT, repoId: 'kept', path: '/srv/kept' })
const serverWorktree = makeWorktree({
  id: OPENED,
  repoId: 'opened',
  path: '/srv/opened',
  hostId: HOST
})

function refreshAllWorktrees(store: ReturnType<typeof createTestStore>): void {
  const result: DetectedWorktreeListResult = {
    repoId: 'kept',
    authoritative: true,
    source: 'git',
    worktrees: [
      { ...localWorktree, ownership: 'orca-managed', selectedCheckout: false, visible: true }
    ]
  }
  store.setState({ detectedWorktreesByRepo: { kept: result } })
  const executionHostId = LOCAL_EXECUTION_HOST_ID
  purgeHydratedWorktrees(store.setState, store.getState, [
    {
      repoId: 'kept',
      hostId: executionHostId,
      refresh: { status: 'admitted', executionHostId, result }
    }
  ])
}

it('restores the tabs of a project its server stopped listing after a save and restart', async () => {
  const store = createTestStore()
  seedStore(store, {
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    repos: [localRepo, serverRepo],
    worktreesByRepo: { kept: [localWorktree], opened: [serverWorktree] },
    tabsByWorktree: {
      [KEPT]: [makeTab({ id: 'tab-kept', worktreeId: KEPT })],
      [OPENED]: [makeTab({ id: 'tab-opened', worktreeId: OPENED })]
    }
  })
  store.setState((state) => ({
    repos: [localRepo],
    ...reconcileFetchedCatalogWorktreeState(state, { reposAtRequest: state.repos }, [localRepo], [])
  }))
  refreshAllWorktrees(store)

  const { snapshots } = buildWorkspaceSessionHostSnapshots(
    buildWorkspaceSessionPayload(store.getState()),
    store.getState()
  )
  const disk = new Map<ExecutionHostId, WorkspaceSessionState>(
    snapshots.map(({ hostId, state }) => [
      hostId ?? LOCAL_EXECUTION_HOST_ID,
      { ...getDefaultWorkspaceSession(), ...state }
    ])
  )
  const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
    {
      get: async (hostId) =>
        disk.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? getDefaultWorkspaceSession()
    },
    [localRepo],
    [HOST]
  )
  const restarted = createTestStore()
  seedStore(restarted, { repos: [localRepo, serverRepo] })
  restarted.getState().hydrateWorkspaceSession(read.session, read)

  expect(restarted.getState().tabsByWorktree[OPENED]?.map((tab) => tab.id)).toEqual(['tab-opened'])
})
