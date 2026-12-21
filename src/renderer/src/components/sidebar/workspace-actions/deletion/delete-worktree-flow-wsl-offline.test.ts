import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { runWorktreeDelete } from './delete-worktree-flow'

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
  [true, 'forget-ssh-workspace'],
  [false, 'delete-worktree']
])(
  'offers Remove from Orca, not Delete, for a workspace inside an offline distro (offline: %s)',
  (offline, modal) => {
    useAppStore.setState({ wslBridgeOffline: offline })
    runWorktreeDelete(ID)
    expect(useAppStore.getState().activeModal).toBe(modal)
  }
)
