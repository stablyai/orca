// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import { repo, worktree } from '../grouping/worktree-list-groups-test-fixtures'
import type { RenderRow } from '../listing/render-row'
import { ProjectDividers } from './ProjectDividers'

afterEach(cleanup)

const header = (
  label: string,
  projectGroupDepth?: number,
  kind: 'project' | 'pinned' = 'project'
): GroupHeaderRow => ({
  type: 'header',
  key: label,
  label,
  count: 1,
  icon: { kind },
  projectGroupDepth
})

const workspace = (sectionKey: string): RenderRow => ({
  type: 'item',
  rowKey: sectionKey,
  sectionKey,
  worktree,
  repo,
  depth: 0,
  groupDepth: 0,
  isLastLineageChild: false,
  lineageChildCount: 0
})

const poppedOut = (label: string): RenderRow => ({
  type: 'project-window-marker',
  key: `window:${label}`,
  windowKey: label,
  windowNumber: 2,
  hostId: 'local',
  repoId: label,
  repo,
  label,
  projectGroupDepth: 0,
  worktreeRefs: []
})

const host = (hostId: 'local' | 'ssh:vm'): RenderRow => ({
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

const settingsOn = { showSidebarProjectDividers: true }

function dividedRows(
  rows: RenderRow[],
  settings: { showSidebarProjectDividers?: boolean } = settingsOn,
  groupBy: 'repo' | 'none' = 'repo'
): number[] {
  const { container } = render(
    <ProjectDividers
      rows={rows}
      virtualItems={rows.map((_, index) => ({ index, key: index, start: index * 30 }))}
      groupBy={groupBy}
      settings={settings}
    />
  )
  return [...container.querySelectorAll('[data-sidebar-project-divider]')].map((line) =>
    Number(line.getAttribute('data-sidebar-project-divider'))
  )
}

// Pinned, then an expanded project, a collapsed one, and another expanded one.
const projects = [
  header('Pinned', undefined, 'pinned'),
  workspace('pinned'),
  header('api', 0),
  workspace('api'),
  workspace('api'),
  header('web', 0),
  header('docs', 0),
  workspace('docs')
]

it('draws no lines by default', () => {
  expect(dividedRows(projects, getDefaultSettings('/home/u'))).toEqual([])
})

it('draws a line below each project’s contents, but not before the first or after the last', () => {
  expect(dividedRows(projects)).toEqual([5, 6])
})

it('draws no lines when the sidebar is not grouped by project', () => {
  expect(
    dividedRows([header('other'), poppedOut('a'), poppedOut('b')], settingsOn, 'none')
  ).toEqual([])
})

it('keeps a group header with its first project and puts the line above the next group', () => {
  expect(
    dividedRows([
      header('Work', 0),
      header('api', 1),
      workspace('api'),
      header('web', 1),
      header('Personal', 0),
      header('blog', 1),
      header('ungrouped', 0)
    ])
  ).toEqual([3, 4, 6])
})

it('starts over in each host section', () => {
  expect(
    dividedRows([
      host('local'),
      header('api', 0),
      header('web', 0),
      host('ssh:vm'),
      header('api', 0)
    ])
  ).toEqual([2])
})

it('separates popped-out projects without splitting one that is only partly popped out', () => {
  expect(
    dividedRows([header('api', 0), poppedOut('api'), workspace('api'), poppedOut('web')])
  ).toEqual([3])
})
