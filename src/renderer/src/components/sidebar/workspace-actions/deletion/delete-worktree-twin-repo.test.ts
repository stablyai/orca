import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import {
  getSelectedWorktreeFromState,
  getWorktreeOnHostFromState
} from '@/store/workspaces/selection/worktree-on-host-selector'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import { runSelectedWorktreeDelete, runWorktreeDelete } from './delete-worktree-flow'
import {
  readWorktreeDeleteIdentities,
  resolveWorktreeBatchDeleteTargets,
  toWorktreeDeleteIdentities
} from './worktree-delete-request'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const git: Repo = { id: 'app', path: '/src/app', displayName: 'app', badgeColor: '', addedAt: 0 }
const folder: Repo = { ...git, kind: 'folder', executionHostId: 'runtime:box' }

describe('folder verdict for a workspace whose repo id is on two hosts', () => {
  it('follows the workspace’s own host, so a git checkout keeps its change checks', () => {
    const repos = [git, folder]
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app', hostId: 'local' })).toBe(false)
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app' })).toBe(false)
    expect(isFolderWorkspaceDelete(repos, { repoId: 'app', hostId: 'runtime:box' })).toBe(true)
    // A lone row needs no host stamp.
    expect(isFolderWorkspaceDelete([folder], { repoId: 'app' })).toBe(true)
  })
})

describe('deleting a workspace whose id a paired server also has on its SSH host', () => {
  const id = 'app::/src/app-fix'
  const own = makeWorktree({ id, repoId: 'app', hostId: 'runtime:box' })
  const ssh = makeWorktree({
    id,
    repoId: 'app',
    hostId: 'ssh:build',
    runtimeOwnerEnvironmentId: 'box'
  })
  const state = (...rows: Worktree[]) => ({ worktreesByRepo: { app: rows } })

  it('refuses when a selection could mean either copy', () => {
    expect(getSelectedWorktreeFromState(state(ssh), id, 'runtime:box')).toBe(ssh)
    // Selected under the server's host, either copy could be meant.
    expect(getSelectedWorktreeFromState(state(own, ssh), id, 'runtime:box')).toBeUndefined()
    // The server's own copy left the list after its delete was confirmed.
    expect(getWorktreeOnHostFromState(state(ssh), id, 'runtime:box')).toBeUndefined()
    expect(getWorktreeOnHostFromState(state(own, ssh), id, 'runtime:box')).toBe(own)
  })

  it('refuses a confirmed delete when only another owner still has the id', () => {
    const resolve = (confirmed: Worktree, left: Worktree) =>
      resolveWorktreeBatchDeleteTargets(
        readWorktreeDeleteIdentities(toWorktreeDeleteIdentities([confirmed])),
        (worktreeId, hostId) => getWorktreeOnHostFromState(state(left), worktreeId, hostId)
      )
    const unstamped = makeWorktree({ id, repoId: 'app' })
    const stamped = makeWorktree({ id, repoId: 'app', hostId: 'local' })
    const otherServer = { ...ssh, runtimeOwnerEnvironmentId: 'other' }

    expect(resolve(unstamped, ssh)).toBeNull()
    expect(resolve(ssh, otherServer)).toBeNull()
    expect(resolve(unstamped, stamped)).toEqual([stamped])
    expect(resolve(ssh, ssh)).toEqual([ssh])
  })

  it("asks before deleting the copy left behind, despite Don't ask again", () => {
    useAppStore.setState({
      ...state(ssh),
      settings: { ...getDefaultSettings('/home/me'), skipDeleteWorktreeConfirm: true }
    })
    runSelectedWorktreeDelete(id, 'runtime:box')
    const { activeModal, modalData, deleteStateByWorktreeId } = useAppStore.getState()
    expect(activeModal).toBe('delete-worktree')
    expect(modalData.allowSkipConfirm).toBe(false)
    expect(deleteStateByWorktreeId).toEqual({})
  })
})

it('keeps the id that was shown when a slow list drops it while the question is open', () => {
  const shown = makeWorktree({ id: 'app::/src/fix', repoId: 'app', checkoutId: 'fix@1' })
  const { checkoutId: _, ...row } = shown
  const resolve = (current: Worktree) =>
    resolveWorktreeBatchDeleteTargets(toWorktreeDeleteIdentities([shown]), () => current)

  expect(resolve(row)?.[0].checkoutId).toBe('fix@1')
  expect(resolve({ ...row, checkoutId: 'fix@2' })).toBeNull()

  useAppStore.setState({
    worktreesByRepo: { app: [row] },
    settings: getDefaultSettings('/home/me')
  })
  runWorktreeDelete(shown.id, { expectedIdentity: shown })
  expect(useAppStore.getState().modalData.worktreeDeleteIdentities).toMatchObject([
    { checkoutId: 'fix@1' }
  ])
})
