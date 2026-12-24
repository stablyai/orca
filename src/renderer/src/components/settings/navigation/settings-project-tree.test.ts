import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { setProjectsHiddenHosts } from '../../../../../shared/project/catalog/hidden-projects'
import { NO_ACTIVITY_STAMPS } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { walkProjectGroupTree } from '../../../../../shared/sidebar-list/sections/project-group-tree'
import { getLogicalRepoOrderRankById } from '../../../../../shared/sidebar-list/sections/project-section-order'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { buildSettingsProjectList } from './settings-project-list'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import {
  buildSettingsProjectGroupAncestors,
  buildSettingsProjectTree,
  collectRepoLastActivityAt,
  getSettingsGroupSectionId,
  type SettingsProjectTreeNode
} from './settings-project-tree'

const makeGroup = (
  overrides: Partial<ProjectGroup> & Pick<ProjectGroup, 'id' | 'name'>
): ProjectGroup => ({
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

const makeRepo = (overrides: Partial<Repo> & Pick<Repo, 'id' | 'path' | 'displayName'>): Repo => ({
  badgeColor: '',
  addedAt: 0,
  ...overrides
})

const toSections = (repos: readonly Repo[]): SettingsProjectNavSection[] =>
  buildSettingsProjectList(repos).map((project) => ({
    id: `repo-${project.representativeRepoId}`,
    title: project.project.displayName,
    project
  }))

function flattenShape(nodes: readonly SettingsProjectTreeNode[]): unknown[] {
  return nodes.map((node) =>
    node.kind === 'group'
      ? {
          group: node.group.id,
          depth: node.depth,
          scripts: node.scriptsEntries.map((entry) => entry.sectionId),
          children: flattenShape(node.children)
        }
      : { repo: node.section.title, id: node.section.id, depth: node.depth }
  )
}

describe('Settings project group tree', () => {
  it('mirrors sidebar nesting, root interleaving, Scripts rows, local collapse, and ancestor reveal', () => {
    const acme = makeGroup({
      id: 'acme',
      name: 'Acme',
      parentPath: '/code/acme',
      createdFrom: 'folder-scan',
      tabOrder: 0,
      rootProjectOrder: 0,
      isCollapsed: true
    })
    const services = makeGroup({ id: 'services', name: 'Services', parentGroupId: 'acme' })
    const oss = makeGroup({ id: 'oss', name: 'Open source', tabOrder: 1, rootProjectOrder: 1000 })
    const unsupported = makeGroup({
      id: 'legacy',
      name: 'Legacy',
      parentPath: '/legacy',
      createdFrom: 'folder-scan',
      executionHostId: 'runtime:old',
      tabOrder: 2,
      rootProjectOrder: 3000
    })

    const repos = [
      makeRepo({ id: 'web', path: '/code/acme/web', displayName: 'web', projectGroupId: 'acme' }),
      makeRepo({
        id: 'api',
        path: '/code/acme/api',
        displayName: 'api',
        projectGroupId: 'services'
      }),
      makeRepo({ id: 'playground', path: '/code/playground', displayName: 'playground' }),
      makeRepo({ id: 'notes', path: '/Users/dev/notes', displayName: 'notes', kind: 'folder' })
    ]

    const tree = buildSettingsProjectTree({
      repoSections: toSections(repos),
      repos,
      projectGroups: [acme, services, oss, unsupported],
      hookSettingsGroups: [acme]
    })
    const acmeScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(acme)!.id)

    expect(flattenShape(tree)).toEqual([
      {
        group: 'acme',
        depth: 0,
        scripts: [acmeScriptsId],
        children: [
          { repo: 'web', id: 'repo-web', depth: 1 },
          {
            group: 'services',
            depth: 1,
            scripts: [],
            children: [{ repo: 'api', id: 'repo-api', depth: 2 }]
          }
        ]
      },
      { group: 'oss', depth: 0, scripts: [], children: [] },
      { repo: 'playground', id: 'repo-playground', depth: 0 },
      { group: 'legacy', depth: 0, scripts: [], children: [] },
      { repo: 'notes', id: 'repo-notes', depth: 0 }
    ])

    const ancestors = buildSettingsProjectGroupAncestors(tree)
    expect(ancestors.get(acmeScriptsId)).toEqual(['acme'])
    expect(ancestors.get('repo-api')).toEqual(['acme', 'services'])
    expect(ancestors.get('repo-playground')).toBeUndefined()
  })

  it('places mixed-host checkouts local-first and preserves host-scoped Scripts on shared group IDs', () => {
    const localGroup = makeGroup({
      id: 'shared',
      name: 'Workspace',
      parentPath: '/local/ws',
      createdFrom: 'folder-scan'
    })
    const remoteGroup = makeGroup({
      id: 'shared',
      name: 'Workspace',
      parentPath: '/remote/ws',
      executionHostId: 'runtime:box',
      createdFrom: 'folder-scan'
    })
    const remoteOnly = makeGroup({
      id: 'remote-only',
      name: 'Remote Only',
      executionHostId: 'runtime:box',
      tabOrder: 1
    })

    // Remote copy appears earlier in catalog order; local copy must still own group placement.
    const repos = [
      makeRepo({
        id: 'app',
        path: '/remote/app',
        displayName: 'app',
        executionHostId: 'runtime:box',
        upstream: { owner: 'org', repo: 'app' },
        projectGroupId: 'remote-only'
      }),
      makeRepo({
        id: 'app',
        path: '/local/app',
        displayName: 'app',
        upstream: { owner: 'org', repo: 'app' },
        projectGroupId: 'shared'
      }),
      makeRepo({
        id: 'cli-box',
        path: '/srv/cli',
        displayName: 'cli',
        executionHostId: 'runtime:box',
        upstream: { owner: 'oss', repo: 'cli' },
        projectGroupId: 'remote-only'
      }),
      makeRepo({
        id: 'cli-old',
        path: '/old/cli',
        displayName: 'cli',
        executionHostId: 'runtime:old',
        upstream: { owner: 'oss', repo: 'cli' },
        projectGroupId: 'shared'
      })
    ]

    const tree = buildSettingsProjectTree({
      repoSections: toSections(repos),
      repos,
      projectGroups: [localGroup, remoteGroup, remoteOnly],
      hookSettingsGroups: [localGroup, remoteGroup]
    })
    const localScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(localGroup)!.id)
    const remoteScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(remoteGroup)!.id)

    expect(flattenShape(tree)).toEqual([
      {
        group: 'shared',
        depth: 0,
        scripts: [localScriptsId, remoteScriptsId],
        children: [{ repo: 'app', id: 'repo-app', depth: 1 }]
      },
      {
        group: 'remote-only',
        depth: 0,
        scripts: [],
        children: [{ repo: 'cli', id: 'repo-cli-box', depth: 1 }]
      }
    ])

    const ancestors = buildSettingsProjectGroupAncestors(tree)
    expect(ancestors.get(localScriptsId)).toEqual(['shared'])
    expect(ancestors.get(remoteScriptsId)).toEqual(['shared'])
  })

  it('ignores hidden-host worktrees in recent activity and matches sidebar walkProjectGroupTree order', () => {
    const group = makeGroup({ id: 'g', name: 'Group' })
    const repoA = makeRepo({
      id: 'shared-id',
      path: '/code/a',
      displayName: 'a',
      projectGroupId: 'g',
      projectGroupOrder: 0
    })
    const repoB = makeRepo({
      id: 'b',
      path: '/code/b',
      displayName: 'b',
      projectGroupId: 'g',
      projectGroupOrder: 1
    })
    const repos = [repoA, repoB]
    const worktreesByRepo = {
      'shared-id': [
        { id: 'wt-local', hostId: 'local' as const, isArchived: false, lastActivityAt: 100 },
        {
          id: 'wt-hidden',
          hostId: 'ssh:hidden-peer' as const,
          isArchived: false,
          lastActivityAt: 9_999
        }
      ],
      b: [{ id: 'wt-b', hostId: 'local' as const, isArchived: false, lastActivityAt: 500 }]
    }

    setProjectsHiddenHosts(new Set(['ssh:hidden-peer']))
    let repoLastActivityAt: Map<string, number>
    try {
      repoLastActivityAt = collectRepoLastActivityAt(repos, worktreesByRepo, NO_ACTIVITY_STAMPS)
    } finally {
      setProjectsHiddenHosts(new Set())
    }
    expect(repoLastActivityAt.get('shared-id')).toBe(100)
    expect(repoLastActivityAt.get('b')).toBe(500)

    const tree = buildSettingsProjectTree({
      repoSections: toSections(repos),
      repos,
      projectGroups: [group],
      hookSettingsGroups: [],
      projectOrderBy: 'recent',
      repoLastActivityAt
    })

    const sidebarIds: string[] = []
    walkProjectGroupTree(
      {
        entries: repos.map((repo) => [
          `repo-${repo.id}`,
          {
            label: repo.displayName,
            items: [{ lastActivityAt: repoLastActivityAt.get(repo.id) }],
            repo,
            repoIds: new Set([repo.id])
          }
        ]),
        projectGroups: [group],
        directWorkspaceCounts: new Map(),
        projectOrderBy: 'recent',
        repoOrder: getLogicalRepoOrderRankById(repos.map((r) => r.id))
      },
      {
        group: () => true,
        projects: (entries) => {
          for (const [key] of entries) {
            sidebarIds.push(key)
          }
        }
      }
    )

    expect(sidebarIds).toEqual(['repo-b', 'repo-shared-id'])
    const groupNode = tree[0]
    expect(groupNode?.kind).toBe('group')
    if (groupNode?.kind === 'group') {
      expect(
        groupNode.children.map((child) => (child.kind === 'repo' ? child.section.id : ''))
      ).toEqual(sidebarIds)
    }
  })
})
