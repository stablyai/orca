import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import { buildMobileProjectSectionCatalog } from '../../../../src/shared/sidebar-list/catalog/mobile-project-sections-contract'
import { ProjectSectionCatalogSchema } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import { buildProjectSectionCatalog } from '../project-sections/project-section-catalog'
import { buildSections } from './workspace-list-sections'
import type { Worktree } from './workspace-list-types'

const row = (worktreeId: string, repoId: string, parentWorktreeId: string | null): Worktree => ({
  worktreeId,
  repoId,
  repo: repoId,
  branch: worktreeId,
  displayName: worktreeId,
  path: `/wt/${worktreeId}`,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null,
  parentWorktreeId
})

/** The phone's own list from the desktop's served catalog: headers, then rows by nesting depth. */
function phoneList(repos: Repo[]) {
  const served = ProjectSectionCatalogSchema.parse(
    buildMobileProjectSectionCatalog(repos, { projects: [], setups: [] }, 'manual')
  )
  const rows = [
    row('notes-main', 'notes', null),
    row('app-main', 'app', 'notes-main'),
    row('app-feature', 'app', 'notes-main')
  ]
  return buildSections({
    t: (_key, fallback) => fallback,
    worktrees: rows,
    sortMode: 'manual',
    filters: NO_WORKSPACE_ROW_FILTERS,
    search: '',
    groupMode: 'repo',
    pinnedIds: new Set(),
    projectCatalog: buildProjectSectionCatalog(served, [], [], null, null)
  }).flatMap((section) => [
    `header ${section.repo?.id ?? section.key}`,
    ...section.data.map(
      (item) => `${'  '.repeat(item.view.lineageDepth ?? 0)}item ${item.row.worktreeId}`
    )
  ])
}

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  displayName: id,
  path: `/src/${id}`,
  badgeColor: '#000000',
  addedAt: 0,
  ...extra
})

// The desktop sidebar's rule (#64345): a shown folder project's row lists a hidden project's rows below it.
describe('a hidden project nested under a folder project on the phone', () => {
  const underNotes = ['header notes', 'item notes-main', '  item app-feature', '  item app-main']

  it('keeps its checkouts listed under the folder', () => {
    expect(
      phoneList([repo('notes', { kind: 'folder' }), repo('app', { kind: 'git', hiddenAt: 1 })])
    ).toEqual(underNotes)
  })

  it('drops them when the parent is a Git project', () => {
    expect(
      phoneList([repo('notes', { kind: 'git' }), repo('app', { kind: 'git', hiddenAt: 1 })])
    ).toEqual(['header notes', 'item notes-main'])
  })
})
