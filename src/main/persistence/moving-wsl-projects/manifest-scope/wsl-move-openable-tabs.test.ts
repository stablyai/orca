import { expect, it } from 'vitest'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { wslMoveOpenableTabs } from './wsl-move-openable-tabs'

const OUTSIDE = 'app::C:\\trees\\app-wt'

const openTabs = (extra: Partial<Repo>, meta?: Partial<WorktreeMeta>) =>
  Object.keys(
    wslMoveOpenableTabs({
      getRepos: () => [
        {
          id: 'app',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
          displayName: 'app',
          badgeColor: '#000',
          addedAt: 0,
          kind: 'git',
          externalWorktreeVisibility: 'hide',
          ...extra
        }
      ],
      getSettings: () => getDefaultSettings('/home/me'),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing rule reads only the creation stamp.
      getWorktreeMeta: () => meta as WorktreeMeta | undefined,
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [OUTSIDE]: [] }
      })
    }).tabsByWorktree
  )

it('keeps the tabs of a workspace Orca made outside the distro', () => {
  expect(openTabs({}, { orcaCreatedAt: 1 })).toEqual([OUTSIDE])
})

it('drops the tabs of a hidden worktree, until it is shown', () => {
  expect(openTabs({})).toEqual([])
  expect(openTabs({ externalWorktreeVisibility: 'show' })).toEqual([OUTSIDE])
})

it('drops the tabs of a worktree whose project is a plain folder now', () => {
  expect(openTabs({ kind: 'folder' }, { orcaCreatedAt: 1 })).toEqual([])
})
