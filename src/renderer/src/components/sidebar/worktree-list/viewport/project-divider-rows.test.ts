import { expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import { applySidebarWindowMarkers } from '#shared/sidebar-list/windows/sidebar-window-markers'
import { repo, worktree } from '../grouping/worktree-list-groups-test-fixtures'
import type { RenderRow } from '../listing/render-row'
import { getProjectDividerRowIndexes } from './project-divider-rows'

const SSH: ExecutionHostId = 'ssh:vm'

const repoOn = (id: string, connectionId?: string): Repo => ({ ...repo, id, connectionId })

const group = (key: string, projectGroupDepth: number): GroupHeaderRow => ({
  type: 'header',
  key,
  label: key,
  count: 1,
  icon: { kind: 'project' },
  projectGroupDepth
})

const project = (key: string, label = key, depth = 0, own = repoOn(key)): GroupHeaderRow => ({
  ...group(key, depth),
  label,
  repo: own
})

const workspace = (repoId: string): RenderRow => ({
  type: 'item',
  rowKey: `${repoId}::/w`,
  sectionKey: repoId,
  worktree: { ...worktree, id: `${repoId}::/w`, repoId },
  repo: repoOn(repoId),
  depth: 0,
  groupDepth: 0,
  isLastLineageChild: false,
  lineageChildCount: 0
})

const host = (hostId: ExecutionHostId): RenderRow => ({
  type: 'host-header',
  key: `host:${hostId}`,
  hostId,
  kind: 'local',
  label: hostId,
  detail: '',
  health: 'local',
  collapsed: false,
  count: 1
})

/** The rows as drawn once these projects are open in their own windows, and which get a line above. */
function popOut(rows: RenderRow[], popped: readonly (readonly [string, ExecutionHostId])[]) {
  const drawn = applySidebarWindowMarkers({
    rows,
    visibleWorktrees: [],
    groupBy: 'repo',
    thisWindowKey: 'main',
    ownership: {
      claims: popped.map(([repoId, hostId], index) => ({
        windowKey: `window-${index}`,
        claims: [{ kind: 'project', hostId, repoId }]
      })),
      ownerByWorkspace: {}
    },
    repoMap: new Map()
  })
  return { types: drawn.map((row) => row.type), lines: [...getProjectDividerRowIndexes(drawn)] }
}

it('puts lines below each project’s contents, expanded or collapsed, and only between projects', () => {
  const rows: RenderRow[] = [
    { ...group('pinned', 0), icon: { kind: 'pinned' } },
    workspace('api'),
    project('api'),
    workspace('api'),
    project('web'),
    project('docs'),
    workspace('docs')
  ]
  expect([...getProjectDividerRowIndexes(rows)]).toEqual([4, 5])
})

it('keeps nested group headers with their first project and separates collapsed groups', () => {
  const rows: RenderRow[] = [
    group('work', 0),
    project('api', 'api', 1),
    workspace('api'),
    group('nested', 1),
    project('lab', 'lab', 2),
    group('collapsed', 0),
    project('blog')
  ]
  expect([...getProjectDividerRowIndexes(rows)]).toEqual([3, 5, 6])
})

it('starts over in each host section', () => {
  const rows = [host('local'), project('api'), project('web'), host(SSH), project('api')]
  expect([...getProjectDividerRowIndexes(rows)]).toEqual([2])
})

it('separates different projects that share a name when one or both are popped out', () => {
  const rows = [project('p1', 'api'), workspace('p1'), project('p2', 'api'), project('p3', ' api ')]
  expect(
    popOut(rows, [
      ['p2', 'local'],
      ['p3', 'local']
    ])
  ).toEqual({
    types: ['header', 'item', 'project-window-marker', 'project-window-marker'],
    lines: [2, 3]
  })
})

it('does not split one project across its hosts, though its repo ids and marker label differ', () => {
  const onHosts: GroupHeaderRow = {
    ...project('p1', ' api ', 0, repoOn('api-local')),
    hostRepos: new Map([
      ['local', repoOn('api-local')],
      [SSH, repoOn('api-ssh', 'vm')]
    ])
  }
  const rows = [onHosts, workspace('api-local'), project('web')]
  expect(popOut(rows, [['api-ssh', SSH]])).toEqual({
    types: ['header', 'project-window-marker', 'item', 'header'],
    lines: [3]
  })
  expect(
    popOut(
      [onHosts, project('web')],
      [
        ['api-local', 'local'],
        ['api-ssh', SSH]
      ]
    )
  ).toEqual({
    types: ['project-window-marker', 'project-window-marker', 'header'],
    lines: [2]
  })
})
