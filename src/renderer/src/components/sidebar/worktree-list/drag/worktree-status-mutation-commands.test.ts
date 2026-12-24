// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import {
  dropWorktreesOnWorkspaceBoard,
  moveWorktreeToStatus,
  moveWorktreesToStatus,
  moveWorktreesToStatusAtIndex
} from './worktree-status-mutation-commands'

const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: toastWarning, error: vi.fn(), dismiss: vi.fn() } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))

const REPO: Repo = { id: 'repo', path: '/r', displayName: 'r', badgeColor: '#999999', addedAt: 1 }
const REMOTE_HOST: ExecutionHostId = 'runtime:remote-1'
const STATUSES = cloneDefaultWorkspaceStatuses()
const HOST_STATUS: WorkspaceStatus = 'host-review'
const HOST_STATUSES: Record<string, WorkspaceStatusDefinition[]> = {
  'remote-1': [{ id: HOST_STATUS, label: 'Host review' }]
}
const originalStoreState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(originalStoreState, true)
  toastWarning.mockClear()
})

function setWorkspaceState(worktrees: readonly Worktree[]) {
  const updateWorktreesMeta = vi.fn(async () => {})
  const updateWorktreeMeta = vi.fn(async () => ({ ok: true }))
  useAppStore.setState({
    sortBy: 'smart',
    worktreesByRepo: { [REPO.id]: [...worktrees] },
    folderWorkspaces: [],
    workspaceStatuses: STATUSES,
    hostWorkspaceStatuses: HOST_STATUSES,
    removedRuntimeEnvironmentIds: new Set<string>(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commands only call these writers
    updateWorktreesMeta: updateWorktreesMeta as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: commands only call these writers
    updateWorktreeMeta: updateWorktreeMeta as never
  })
  return { updateWorktreesMeta, updateWorktreeMeta }
}

const localWorktree = (id: string) =>
  makeWorktree({ id, repoId: REPO.id, hostId: 'local', displayName: id })
const remoteWorktree = (id: string) =>
  makeWorktree({
    id,
    repoId: REPO.id,
    hostId: REMOTE_HOST,
    runtimeOwnerEnvironmentId: 'remote-1',
    displayName: id
  })

describe('sidebar status drop from another paired host', () => {
  it('warns and skips a single card moved to a status only its paired host owns', () => {
    const local = localWorktree('L1')
    const { updateWorktreeMeta } = setWorkspaceState([local])

    moveWorktreeToStatus({ workspaceStatuses: STATUSES, sortBy: 'smart' }, local.id, HOST_STATUS)

    expect(updateWorktreeMeta).not.toHaveBeenCalled()
    expect(toastWarning).toHaveBeenCalledWith('This status belongs to a different host.')
  })

  it('warns partially and only writes the paired host cards for a mixed drop', () => {
    const local = localWorktree('L1')
    const remote = remoteWorktree('R1')
    const { updateWorktreesMeta } = setWorkspaceState([local, remote])

    moveWorktreesToStatusAtIndex(
      { workspaceStatuses: STATUSES, sortBy: 'smart' },
      { worktreeIds: ['L1', 'R1'], status: HOST_STATUS, dropIndex: 0, groups: [] }
    )

    expect(toastWarning).toHaveBeenCalledWith(
      'Some workspaces cannot use a status from another host.'
    )
    expect(updateWorktreesMeta).toHaveBeenCalledWith([
      { worktreeId: 'R1', updates: { workspaceStatus: HOST_STATUS }, executionHostId: REMOTE_HOST }
    ])
  })

  it('warns and skips a card dropped into a paired host board lane', () => {
    const local = localWorktree('L1')
    const { updateWorktreesMeta } = setWorkspaceState([local])

    dropWorktreesOnWorkspaceBoard(
      { workspaceStatuses: STATUSES, sortBy: 'smart' },
      { worktreeIds: ['L1'], status: HOST_STATUS, dropIndex: 0, groups: [] }
    )

    expect(updateWorktreesMeta).not.toHaveBeenCalled()
    expect(toastWarning).toHaveBeenCalledWith('This status belongs to a different host.')
  })

  it('warns partially and leaves a refused same-id host twin untouched', () => {
    const localTwin = localWorktree('T1')
    const remoteTwin = remoteWorktree('T1')
    const { updateWorktreesMeta } = setWorkspaceState([localTwin, remoteTwin])

    moveWorktreesToStatus({ workspaceStatuses: STATUSES, sortBy: 'smart' }, ['T1'], HOST_STATUS, [
      { id: 'T1', hostId: 'local' },
      { id: 'T1', hostId: REMOTE_HOST }
    ])

    expect(toastWarning).toHaveBeenCalledWith(
      'Some workspaces cannot use a status from another host.'
    )
    expect(updateWorktreesMeta).toHaveBeenCalledWith([
      { worktreeId: 'T1', updates: { workspaceStatus: HOST_STATUS }, executionHostId: REMOTE_HOST }
    ])
  })
})
