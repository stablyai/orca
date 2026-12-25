// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { WorktreeMetaBatchUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-update-options'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import { dropWorktreesOnWorkspaceBoard } from './worktree-status-mutation-commands'

const REMOTE_HOST: ExecutionHostId = 'runtime:remote-1'
const STATUSES = cloneDefaultWorkspaceStatuses()
const HOST_STATUS = 'host-review'
const originalStoreState = useAppStore.getState()

afterEach(() => useAppStore.setState(originalStoreState, true))

it('keeps the order of cards in other lanes when a paired-host lane drop re-ranks every card', () => {
  const shared = STATUSES[0]!.id
  const card = (id: string, hostId: ExecutionHostId, workspaceStatus: string, sortOrder: number) =>
    makeWorktree({ id, repoId: 'repo', hostId, displayName: id, workspaceStatus, sortOrder })
  const local = card('L', 'local', shared, 4)
  const remote = card('R', REMOTE_HOST, shared, 3)
  const first = card('H1', REMOTE_HOST, HOST_STATUS, 2)
  const second = card('H2', REMOTE_HOST, HOST_STATUS, 1)
  const [localKey, remoteKey, firstKey, secondKey] = [local, remote, first, second].map(
    getWorktreeHostIdentity
  )
  const ranks = new Map<string, number>()
  const updateWorktreesMeta = vi.fn(async (updates: readonly WorktreeMetaBatchUpdate[]) => {
    for (const { worktreeId, executionHostId, updates: meta } of updates) {
      ranks.set(
        getWorktreeHostIdentity({ id: worktreeId, hostId: executionHostId }),
        meta.manualOrder ?? Number.NaN
      )
    }
  })
  useAppStore.setState({
    sortBy: 'manual',
    worktreesByRepo: { repo: [local, remote, first, second] },
    folderWorkspaces: [],
    workspaceStatuses: STATUSES,
    hostWorkspaceStatuses: { 'remote-1': [{ id: HOST_STATUS, label: 'Host review' }] },
    removedRuntimeEnvironmentIds: new Set<string>(),
    updateWorktreesMeta
  })

  dropWorktreesOnWorkspaceBoard(
    { workspaceStatuses: STATUSES, sortBy: 'manual' },
    {
      worktreeIds: ['H2'],
      status: HOST_STATUS,
      dropIndex: 0,
      groups: [
        { key: shared, worktreeIds: [localKey!, remoteKey!] },
        { key: HOST_STATUS, worktreeIds: [firstKey!, secondKey!] }
      ]
    }
  )

  const ranked = [...ranks].sort(([, a], [, b]) => b - a).map(([key]) => key)
  expect(ranked).toEqual([localKey, remoteKey, secondKey, firstKey])
})
