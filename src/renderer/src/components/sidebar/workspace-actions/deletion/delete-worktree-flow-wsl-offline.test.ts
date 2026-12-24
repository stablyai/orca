import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { runWorktreeBatchDelete, runWorktreeDelete } from './delete-worktree-flow'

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
