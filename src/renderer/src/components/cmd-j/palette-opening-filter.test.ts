import { expect, it } from 'vitest'
import { stampBotGroupHost } from '@/lib/bot-group-catalog-snapshot'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  makeFolderWorkspace,
  makeGroup,
  makeUnifiedTab
} from '../worktree-jump/worktree-jump-palette-test-fixtures'
import { paletteFilterForResolvedSelection, resolvePaletteFilterSelection } from './palette-filter'
import { worktreeJumpPaletteOpeningFilter } from './palette-opening-filter'

it('seeds the focused workspace machine, or the sidebar on a global view', () => {
  const workspaceId = 'repo::/project'
  const folder = 'folder:home'
  const remote = { hostIds: ['runtime:remote'], repoIds: [] }
  const sidebar = { hostIds: ['local', 'runtime:other'], repoIds: ['project'] }
  const empty = { hostIds: [], repoIds: [] }
  const hosts: { id: ExecutionHostId }[] = [
    { id: 'local' },
    { id: 'runtime:other' },
    { id: 'runtime:remote' }
  ]
  const state: AppState = {
    ...useAppStore.getInitialState(),
    activeView: 'terminal',
    activeWorkspaceKey: worktreeWorkspaceKey(workspaceId),
    activeWorktreeId: workspaceId,
    activeWorkspaceExecutionHostId: 'runtime:remote',
    visibleWorkspaceHostIds: ['local', 'runtime:other'],
    filterRepoIds: ['project']
  }
  const filter = (
    overrides: Partial<AppState> = {},
    groups: readonly BotGroup[] = [],
    picker = hosts,
    sharedBotPending = false
  ) =>
    paletteFilterForResolvedSelection(
      resolvePaletteFilterSelection(
        worktreeJumpPaletteOpeningFilter({ ...state, ...overrides }, sharedBotPending, groups),
        picker,
        picker
      )
    )
  const focused = (
    id: string,
    contentType: Tab['contentType'],
    executionHostId?: ExecutionHostId
  ) => {
    const tab = { ...makeUnifiedTab('tab', id, 'thread', 'Front'), contentType, executionHostId }
    return {
      unifiedTabsByWorktree: { [id]: [tab] },
      groupsByWorktree: { [id]: [makeGroup(id, [tab.id])] },
      activeGroupIdByWorktree: { [id]: tab.groupId }
    }
  }
  const selectedFolder = { activeWorkspaceKey: folder, activeWorktreeId: folder } as const
  for (const type of ['terminal', 'editor', 'diff', 'browser', 'agent-session'] as const) {
    expect(filter(focused(workspaceId, type))).toEqual(remote)
  }
  expect(filter(focused(workspaceId, 'agent-session', 'local'))).toEqual({
    hostIds: ['local'],
    repoIds: []
  })
  expect(filter(selectedFolder)).toEqual(remote)
  const localFolder = makeFolderWorkspace({ id: 'home', executionHostId: 'local' })
  const remoteFolder = makeFolderWorkspace({ id: 'home', executionHostId: 'runtime:remote' })
  const noSelectionHost = { ...selectedFolder, activeWorkspaceExecutionHostId: null }
  expect(filter({ ...noSelectionHost, folderWorkspaces: [remoteFolder] })).toEqual(remote)
  expect(filter({ ...noSelectionHost, folderWorkspaces: [localFolder, remoteFolder] })).toEqual(
    empty
  )

  const room = stampBotGroupHost('runtime:remote', {
    id: 'room',
    name: 'Room',
    hostId: 'local',
    folder: 'home',
    folderWorkspaceId: 'home',
    revision: 1,
    createdAt: 1,
    members: [],
    replyMode: { kind: 'all' },
    threads: [{ id: 'thread', createdAt: 1, members: [] }]
  })
  expect(filter({ ...noSelectionHost, ...focused(folder, 'room') }, [room])).toEqual(remote)
  expect(filter({ activeView: 'tasks' })).toEqual(sidebar)
  expect(filter({ activeWorkspaceKey: null, activeWorktreeId: null })).toEqual(sidebar)
  expect(filter({ activeView: 'skills' })).toEqual(empty)
  expect(
    filter({
      activeWorkspaceKey: personWorkspaceKey({
        folderWorkspaceId: 'home',
        botId: 'bot',
        accountId: 'teammate'
      })
    })
  ).toEqual(empty)
  expect(filter({ activeWorkspaceExecutionHostId: 'runtime:shared' })).toEqual(empty)
  expect(filter({}, [], hosts, true)).toEqual(empty)
  expect(filter({ activeView: 'tasks' }, [], hosts.slice(0, 1))).toEqual(empty)
  expect(resolvePaletteFilterSelection(sidebar, hosts, hosts.slice(0, 1))).toBe(sidebar)
})
