import { expect, it } from 'vitest'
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
const hostHeader = (hostId: 'local' | 'ssh:box', collapsed: boolean) =>
  ({
    type: 'host-header',
    key: `host:${hostId}`,
    hostId,
    kind: hostId === 'local' ? 'local' : 'ssh',
    label: hostId,
    detail: '',
    health: 'available',
    collapsed,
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
function reveal(renderRows: RevealArgs['renderRows'], collapsed: string[]) {
  const toggled: string[] = []
  const ready = preparePendingSidebarRowReveal(
    {
      groupBy: 'repo',
      renderRows,
      repoMap: new Map([[remoteRepo.id, remoteRepo]]),
      projectGroups: [group],
      collapsedGroups: new Set(collapsed),
      toggleGroup: (key) => toggled.push(key),
      defaultHostId: 'local',
      scrollRef: { current: null }
    },
    { rowKey: 'repo:r', behavior: 'auto' }
  )
  return { toggled, ready }
}

it("opens the target's folded host before touching another host's group fold", () => {
  expect(
    reveal(
      [hostHeader('local', false), groupHeader('local'), hostHeader('ssh:box', true)],
      ['project-group:G', 'host:ssh:box']
    )
  ).toEqual({ toggled: ['host:ssh:box'], ready: false })
  expect(
    reveal(
      [
        hostHeader('local', false),
        groupHeader('local'),
        hostHeader('ssh:box', false),
        groupHeader('ssh:box')
      ],
      ['project-group:G', 'project-group:G:host:ssh:box']
    )
  ).toEqual({ toggled: ['project-group:G:host:ssh:box'], ready: false })
})
