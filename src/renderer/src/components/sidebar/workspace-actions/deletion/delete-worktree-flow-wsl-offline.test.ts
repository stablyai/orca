import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { runWorktreeBatchDelete, runWorktreeDelete } from './delete-worktree-flow'
import { isForgetWorkspaceSelectionCurrent } from './ForgetSshWorkspaceDialog'
import { readWorktreeDeleteIdentities } from './worktree-delete-request'

const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'
const ID = `web::${MIRRORED}`

const repo: Repo = {
  id: 'web',
  path: 'C:\\src\\web',
  displayName: 'web',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delete funnel reads only these row fields.
const row = {
  id: ID,
  repoId: 'web',
  path: MIRRORED,
  displayName: 'web-feature',
  instanceId: 'i1',
  isMainWorktree: false
} as Worktree

beforeEach(() => {
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { web: [row] },
    activeModal: 'none',
    modalData: {}
  })
})

it.each([
  ['single', true, 'forget-ssh-workspace'],
  ['single', false, 'delete-worktree'],
  ['batch', true, 'forget-ssh-workspace'],
  ['batch', false, 'delete-worktree']
])(
  'offers Remove from Orca, not Delete, for a workspace inside an offline distro (%s, offline: %s)',
  (entry, offline, modal) => {
    useAppStore.setState({ wslBridgeOffline: offline })
    if (entry === 'batch') {
      runWorktreeBatchDelete([ID])
    } else {
      runWorktreeDelete(ID)
    }
    expect(useAppStore.getState().activeModal).toBe(modal)
  }
)

it('offers Remove from Orca (orphaned-project) for main and linked worktrees whose project is gone', () => {
  const mainRow: Worktree = { ...row, isMainWorktree: true }
  useAppStore.setState({ repos: [], worktreesByRepo: { web: [mainRow] }, modalData: {} })
  runWorktreeDelete(ID)
  expect(useAppStore.getState().activeModal).toBe('forget-ssh-workspace')
  const mainModalData = useAppStore.getState().modalData
  expect(mainModalData).toMatchObject({
    worktreeId: ID,
    resolution: { kind: 'orphaned-project', executionHostId: null }
  })
  const mainIdentities = readWorktreeDeleteIdentities(
    mainModalData && typeof mainModalData === 'object'
      ? Reflect.get(mainModalData, 'worktreeDeleteIdentities')
      : undefined
  )
  expect(
    isForgetWorkspaceSelectionCurrent(useAppStore.getState(), mainIdentities, {
      kind: 'orphaned-project',
      executionHostId: null
    })
  ).toBe(true)
  expect(
    isForgetWorkspaceSelectionCurrent(useAppStore.getState(), mainIdentities, {
      kind: 'wsl-offline',
      distro: 'Ubuntu',
      executionHostId: null
    })
  ).toBe(false)
  useAppStore.setState({ repos: [repo], worktreesByRepo: { web: [mainRow] } })
  expect(
    isForgetWorkspaceSelectionCurrent(useAppStore.getState(), mainIdentities, {
      kind: 'orphaned-project',
      executionHostId: null
    })
  ).toBe(false)
  useAppStore.setState({ repos: [], worktreesByRepo: { web: [{ ...mainRow, instanceId: 'i2' }] } })
  expect(
    isForgetWorkspaceSelectionCurrent(useAppStore.getState(), mainIdentities, {
      kind: 'orphaned-project',
      executionHostId: null
    })
  ).toBe(false)

  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { web: [mainRow] },
    activeModal: 'none',
    modalData: {}
  })
  runWorktreeDelete(ID)
  expect(useAppStore.getState().activeModal).toBe('confirm-remove-folder')

  useAppStore.setState({
    repos: [],
    worktreesByRepo: { web: [row] },
    activeModal: 'none',
    modalData: {}
  })
  runWorktreeDelete(ID)
  expect(useAppStore.getState().activeModal).toBe('forget-ssh-workspace')
  expect(useAppStore.getState().modalData).toMatchObject({
    worktreeId: ID,
    resolution: { kind: 'orphaned-project', executionHostId: null }
  })

  useAppStore.setState({ activeModal: 'none', modalData: {} })
  const onDeleted = () => {}
  runWorktreeBatchDelete([ID], { onDeleted })
  expect(useAppStore.getState().activeModal).toBe('forget-ssh-workspace')
  expect(useAppStore.getState().modalData).toMatchObject({
    worktreeId: ID,
    resolution: { kind: 'orphaned-project', executionHostId: null },
    onDeleted
  })
})
