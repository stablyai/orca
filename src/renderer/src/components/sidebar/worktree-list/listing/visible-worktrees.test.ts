// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import {
  remoteRepo,
  remoteWorktree,
  repo,
  worktree
} from '../grouping/worktree-list-groups-test-fixtures'
import {
  areAllProjectsCollapsed,
  getRenderedProjectCollapseKeys,
  setAllProjectsCollapsed
} from './project-collapse-all'
import { visibleSidebarFolders } from './use-host-visible-scope'
import { computeUnmountedSidebarRows, getVisibleWorktreeShortcutTargets } from './visible-worktrees'

afterEach(() => {
  setBotHostListing({ hosts: [], updateNeeded: [] })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each(['flat', 'nested'])(
  'expands %s local projects without losing saved SSH folds',
  (layout) => {
    const parent = makeProjectGroup()
    const child = { ...parent, id: 'child', parentGroupId: parent.id }
    const nested = layout === 'nested'
    const collapsedGroups = new Set([
      'project:repo:repo-1',
      'project:repo:repo-remote',
      ...(nested ? ['project-group:group-1', 'project-group:child'] : [])
    ])
    useAppStore.setState({
      groupBy: 'repo',
      showSleepingWorkspaces: true,
      visibleWorkspaceHostIds: ['local'],
      repos: [nested ? { ...repo, projectGroupId: child.id } : repo, remoteRepo],
      projectGroups: nested ? [parent, child] : [],
      worktreesByRepo: {
        [repo.id]: [{ ...worktree, hostId: 'local' }],
        [remoteRepo.id]: [{ ...remoteWorktree, hostId: 'ssh:gpu-vm' }]
      },
      collapsedGroups
    })
    const keys = getRenderedProjectCollapseKeys(computeUnmountedSidebarRows())
    expect(keys).toEqual([nested ? 'project-group:group-1' : 'project:repo:repo-1'])
    expect(setAllProjectsCollapsed(collapsedGroups, keys, false)).toEqual(
      new Set(['project:repo:repo-remote'])
    )
  }
)

it('folds open SSH Pinned with an already folded project and preserves Local Pinned', () => {
  const collapsedGroups = new Set(['pinned', 'project:repo:repo-remote'])
  const remote = { ...remoteWorktree, hostId: 'ssh:gpu-vm' } as const
  useAppStore.setState({
    groupBy: 'repo',
    showSleepingWorkspaces: true,
    visibleWorkspaceHostIds: ['ssh:gpu-vm'],
    repos: [repo, remoteRepo],
    worktreesByRepo: {
      [remoteRepo.id]: [
        remote,
        { ...remote, id: 'pin', path: `${remote.path}-pin`, isPinned: true }
      ]
    },
    collapsedGroups
  })
  const keys = getRenderedProjectCollapseKeys(computeUnmountedSidebarRows())
  const collapse = !areAllProjectsCollapsed(keys, collapsedGroups)
  const folded = setAllProjectsCollapsed(collapsedGroups, keys, collapse)
  expect(folded).toEqual(new Set(['pinned', 'project:repo:repo-remote', 'pinned:host:ssh:gpu-vm']))
  expect(setAllProjectsCollapsed(folded, keys, false)).toEqual(new Set(['pinned']))
})

it('pending shortcuts hide bot workers and top-level bot workspaces when hide setting is on', () => {
  const bot = makeTestBot()
  const owner = { botId: bot.id, installationId: 'local-store', how: 'created' } as const
  const topOwner = { ...owner, placement: 'top-level' } as const
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([bot])
  useAppStore.setState({
    repos: [repo],
    projectGroups: [makeProjectGroup()],
    groupBy: 'repo',
    showSleepingWorkspaces: true,
    hideWorkspacesFromOtherDevices: true,
    hideBotCreatedWorkspaces: true,
    folderWorkspaces: [
      makeFolderWorkspace({ id: bot.folderWorkspaceId, projectGroupId: 'bots' }),
      makeFolderWorkspace({ id: 'mine' }),
      makeFolderWorkspace({
        id: 'other',
        creatorProvenance: { kind: 'paired-device', deviceId: 'other' }
      }),
      makeFolderWorkspace({ id: 'worker', botOwner: owner }),
      makeFolderWorkspace({ id: 'top-folder', botOwner: topOwner })
    ],
    worktreesByRepo: {
      [repo.id]: [
        { ...worktree, hostId: 'local', id: 'regular' },
        { ...worktree, hostId: 'local', id: 'worker', botOwner: owner },
        { ...worktree, hostId: 'local', id: 'top', botOwner: topOwner }
      ]
    }
  })
  const targets = () =>
    getVisibleWorktreeShortcutTargets()
      .map(({ id }) => id)
      .sort()
  expect(targets()).toEqual(['folder:mine', 'regular'])
  useAppStore.setState({ hideWorkspacesFromOtherDevices: false, hideBotCreatedWorkspaces: false })
  expect(targets()).toEqual([
    'folder:mine',
    'folder:other',
    'folder:top-folder',
    'folder:worker',
    'regular',
    'top',
    'worker'
  ])
})

it('filters unrelated folder workspaces in visibleSidebarFolders and restores them when cleared', () => {
  const groupA = { ...makeProjectGroup(), id: 'pg-a' }
  const groupB = { ...makeProjectGroup(), id: 'pg-b' }
  const repoA = { ...repo, id: 'repo-a', projectGroupId: groupA.id }
  const repoB = { ...repo, id: 'repo-b', projectGroupId: groupB.id }
  const folderA = makeFolderWorkspace({ id: 'fw-a', projectGroupId: groupA.id })
  const folderB = makeFolderWorkspace({ id: 'fw-b', projectGroupId: groupB.id })

  const filtered = visibleSidebarFolders(
    [folderA, folderB],
    [groupA, groupB],
    null,
    'local',
    undefined,
    undefined,
    { filterRepoIds: [repoA.id], repos: [repoA, repoB] }
  )
  expect(filtered.map((folder) => folder.id)).toEqual(['fw-a'])

  const cleared = visibleSidebarFolders(
    [folderA, folderB],
    [groupA, groupB],
    null,
    'local',
    undefined,
    undefined,
    { filterRepoIds: [], repos: [repoA, repoB] }
  )
  expect(cleared.map((folder) => folder.id)).toEqual(['fw-a', 'fw-b'])
})
