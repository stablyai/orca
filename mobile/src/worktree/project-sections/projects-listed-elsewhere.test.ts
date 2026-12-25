import { expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { ServedProjectSections } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../src/shared/workspace-view/workspace-row-filters'
import { buildSections } from '../workspace-list/workspace-list-sections'
import { buildProjectSectionCatalog } from './project-section-catalog'

it('opens no empty section for a project only a server listed under its own pairing carries', () => {
  const setup = (project: string, repoId: string, hostId: ExecutionHostId) => ({
    id: `setup-${repoId}`,
    projectId: `github:o/${project}`,
    hostId,
    repoId,
    path: `/${repoId}`,
    displayName: project,
    setupMethod: 'imported-existing-folder' as const
  })
  const served: ServedProjectSections = {
    repos: [
      {
        id: 'repo-shared-direct',
        path: '/sd',
        displayName: 'shared',
        executionHostId: 'runtime:direct'
      },
      { id: 'repo-local', path: '/l', displayName: 'local' },
      { id: 'repo-direct', path: '/d', displayName: 'direct', executionHostId: 'runtime:direct' },
      {
        id: 'repo-relayed',
        path: '/r',
        displayName: 'relayed',
        executionHostId: 'runtime:relayed'
      },
      { id: 'repo-shared-local', path: '/sl', displayName: 'shared' },
      { id: 'repo-hidden-local', path: '/hl', displayName: 'hidden', hiddenAt: 1 },
      {
        id: 'repo-hidden-direct',
        path: '/hd',
        displayName: 'hidden',
        executionHostId: 'runtime:direct'
      }
    ],
    projects: [
      { id: 'github:o/shared', displayName: 'shared' },
      { id: 'github:o/hidden', displayName: 'hidden' }
    ],
    setups: [
      setup('shared', 'repo-shared-local', 'local'),
      setup('shared', 'repo-shared-direct', 'runtime:direct'),
      setup('hidden', 'repo-hidden-local', 'local'),
      setup('hidden', 'repo-hidden-direct', 'runtime:direct')
    ],
    projectOrderBy: 'manual'
  }
  const catalog = {
    ...buildProjectSectionCatalog(served, [], [], null, null),
    unlistedHostIds: ['runtime:direct']
  }
  const sections = buildSections({
    t: (_key, fallback) => fallback,
    worktrees: [],
    sortMode: 'manual',
    filters: NO_WORKSPACE_ROW_FILTERS,
    search: '',
    groupMode: 'repo',
    pinnedIds: new Set(),
    projectCatalog: catalog
  })

  // A shown project keeps its place and header copy; a project whose desktop copy is hidden, like a
  // server-only one, opens no section from the server's copy.
  expect(sections.map((section) => [section.key, section.repo?.id])).toEqual([
    ['project:github:o/shared', 'repo-shared-direct'],
    ['repo:repo-local', 'repo-local'],
    ['repo:repo-relayed', 'repo-relayed']
  ])
})
