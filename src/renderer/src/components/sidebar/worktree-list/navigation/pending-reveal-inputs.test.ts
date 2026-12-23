import { expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { preparePendingSidebarRowReveal } from './pending-reveal-inputs'

type RevealArgs = Parameters<typeof preparePendingSidebarRowReveal>[0]

const group: ProjectGroup = {
  id: 'G',
  name: 'G',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}
const remoteRepo: Repo = {
  id: 'r',
  path: '/r',
  displayName: 'r',
  badgeColor: '#000',
  addedAt: 0,
  connectionId: 'box',
  projectGroupId: 'G'
}
const hostHeader = (hostId: 'local' | 'ssh:box', collapsedHeaderKeys?: string[]) =>
  ({
    type: 'host-header',
    key: `host:${hostId}`,
    hostId,
    kind: hostId === 'local' ? 'local' : 'ssh',
    label: hostId,
    detail: '',
    health: 'available',
    collapsed: collapsedHeaderKeys !== undefined,
    collapsedHeaderKeys,
    count: 1
  }) as const
const groupHeader = (hostId: 'local' | 'ssh:box') =>
  ({
    type: 'header',
    key: 'project-group:G',
    label: 'G',
    count: 1,
    tone: '',
    icon: { kind: 'project' },
    projectGroup: group,
    hostId,
    ...(hostId === 'local' ? {} : { collapseKey: `project-group:G:host:${hostId}` })
  }) as const

/** The keys one reveal pass toggles for the remote project, and whether it is ready to scroll. */
function reveal(
  renderRows: RevealArgs['renderRows'],
  collapsed: string[],
  target: { rowKey: string; groups: ProjectGroup[]; repo: Repo; folders?: FolderWorkspace[] } = {
    rowKey: 'repo:r',
    groups: [group],
    repo: remoteRepo
  }
) {
  const toggled: string[] = []
  const ready = preparePendingSidebarRowReveal(
    {
      groupBy: 'repo',
      renderRows,
      repoMap: new Map([[target.repo.id, target.repo]]),
      visibleFolderWorkspaces: target.folders ?? [],
      projectGroups: target.groups,
      collapsedGroups: new Set(collapsed),
      toggleGroup: (key) => toggled.push(key),
      defaultHostId: 'local',
      scrollRef: { current: null }
    },
    { rowKey: target.rowKey, behavior: 'auto' }
  )
  return { toggled, ready }
}

const localRows = [hostHeader('local'), groupHeader('local')]
const localFold = 'project-group:G'
const remoteFold = 'project-group:G:host:ssh:box'

it("unfolds the target's host and group, one pass at a time, and leaves the local fold alone", () => {
  const remoteKeys = ['project-group:G', 'repo:r']
  expect(
    reveal(
      [...localRows, hostHeader('ssh:box', remoteKeys)],
      [localFold, remoteFold, 'host:ssh:box']
    )
  ).toEqual({ toggled: ['host:ssh:box'], ready: false })

  const remoteOpen = [...localRows, hostHeader('ssh:box'), groupHeader('ssh:box')]
  expect(reveal(remoteOpen, [localFold, remoteFold])).toEqual({
    toggled: [remoteFold],
    ready: false
  })

  const target = {
    ...groupHeader('ssh:box'),
    key: 'repo:r',
    repo: remoteRepo,
    projectGroup: undefined
  }
  expect(reveal([...remoteOpen, target], [localFold])).toEqual({ toggled: [], ready: true })
})

it("opens a nested group's own host and leaves the same-named local parent folded", () => {
  const nested: ProjectGroup = { ...group, id: 'H', name: 'H', parentGroupId: 'G' }
  const emptyRemoteNested: ProjectGroup = { ...nested, connectionId: 'box' }
  const rows = [...localRows, hostHeader('ssh:box', ['project-group:G', 'project-group:H'])]
  const opensRemoteHost = { toggled: ['host:ssh:box'], ready: false }

  const withRemoteRepo = {
    rowKey: 'project-group:H',
    groups: [group, nested],
    repo: { ...remoteRepo, projectGroupId: 'H' }
  }
  expect(reveal(rows, [localFold, 'host:ssh:box'], withRemoteRepo)).toEqual(opensRemoteHost)

  const withoutRepos = { ...withRemoteRepo, groups: [group, emptyRemoteNested], repo: remoteRepo }
  expect(reveal(rows, [localFold, 'host:ssh:box'], withoutRepos)).toEqual(opensRemoteHost)

  const remoteFolder: FolderWorkspace = {
    id: 'f',
    projectGroupId: 'H',
    name: 'f',
    folderPath: '/f',
    connectionId: 'box',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  const withRemoteFolder = { ...withRemoteRepo, repo: remoteRepo, folders: [remoteFolder] }
  expect(reveal(rows, [localFold, 'host:ssh:box'], withRemoteFolder)).toEqual(opensRemoteHost)
})

it('does not open a folded host section that lacks the requested header', () => {
  const { toggled } = reveal([hostHeader('ssh:box', ['repo:other'])], ['host:ssh:box'])
  expect(toggled).toEqual([])
})
