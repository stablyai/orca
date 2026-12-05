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
  getSettingsProjectNavPaddingStart,
  type SettingsProjectTreeNode
} from './settings-project-tree'

function makeGroup(
  overrides: Partial<ProjectGroup> & Pick<ProjectGroup, 'id' | 'name'>
): ProjectGroup {
  return {
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path' | 'displayName'>): Repo {
  return {
    badgeColor: '',
    addedAt: 0,
    ...overrides
  }
}

function flattenShape(nodes: readonly SettingsProjectTreeNode[]): unknown[] {
  return nodes.map((node) =>
    node.kind === 'group'
      ? {
          group: node.group.id,
          depth: node.depth,
          scripts: node.scriptsEntries.map((entry) => entry.sectionId),
          children: flattenShape(node.children)
        }
      : {
          repo: node.section.title,
          id: node.section.id,
          depth: node.depth
        }
  )
}

describe('Settings project group tree', () => {
  it('mirrors sidebar nesting, root interleaving, local-first checkout placement, and folder-backed scripts', () => {
    const acme = makeGroup({
      id: 'acme',
      name: 'Acme',
      parentPath: '/code/acme',
      createdFrom: 'folder-scan',
      tabOrder: 0,
      rootProjectOrder: 0,
      isCollapsed: true
    })
    const services = makeGroup({
      id: 'services',
      name: 'Services',
      parentGroupId: 'acme',
      tabOrder: 0
    })
    const oss = makeGroup({
      id: 'oss',
      name: 'Open source',
      tabOrder: 1,
      rootProjectOrder: 1000
    })
    const gpu = makeGroup({
      id: 'gpu',
      name: 'GPU box',
      parentPath: '/srv/src',
      createdFrom: 'folder-scan',
      executionHostId: 'runtime:devbox',
      tabOrder: 2,
      rootProjectOrder: 4500
    })
    const unsupportedFolderGroup = makeGroup({
      id: 'legacy-remote',
      name: 'Legacy box',
      parentPath: '/legacy',
      createdFrom: 'folder-scan',
      executionHostId: 'runtime:old',
      tabOrder: 3,
      rootProjectOrder: 5500
    })

    // Remote checkout of `api` appears earlier in catalog order than its local checkout,
    // and sits in `gpu`, while its local checkout sits in `services`. Local must win.
    const apiRemote = makeRepo({
      id: 'api-remote',
      path: '/srv/src/api',
      displayName: 'api',
      executionHostId: 'runtime:devbox',
      upstream: { owner: 'acme', repo: 'api' },
      projectGroupId: 'gpu',
      projectGroupOrder: 0
    })
    const web = makeRepo({
      id: 'web',
      path: '/code/acme/web',
      displayName: 'web',
      projectGroupId: 'acme',
      projectGroupOrder: 0
    })
    const infra = makeRepo({
      id: 'infra',
      path: '/code/acme/infra',
      displayName: 'infra',
      projectGroupId: 'acme',
      projectGroupOrder: 1
    })
    const apiLocal = makeRepo({
      id: 'api-local',
      path: '/code/acme/api',
      displayName: 'api',
      upstream: { owner: 'acme', repo: 'api' },
      projectGroupId: 'services',
      projectGroupOrder: 0
    })
    const playground = makeRepo({
      id: 'playground',
      path: '/code/playground',
      displayName: 'playground'
    })
    const ml = makeRepo({
      id: 'ml',
      path: '/srv/src/ml-jobs',
      displayName: 'ml-jobs',
      executionHostId: 'runtime:devbox',
      projectGroupId: 'gpu',
      projectGroupOrder: 1
    })
    const notes = makeRepo({
      id: 'notes',
      path: '/Users/dev/notes',
      displayName: 'notes',
      kind: 'folder'
    })

    // Remote-only multi-checkout repo: earliest catalog rank wins (`cli-devbox` in `oss`).
    const cliDevbox = makeRepo({
      id: 'cli-devbox',
      path: '/srv/cli',
      displayName: 'cli',
      executionHostId: 'runtime:devbox',
      upstream: { owner: 'oss', repo: 'cli' },
      projectGroupId: 'oss',
      projectGroupOrder: 0
    })
    const cliOther = makeRepo({
      id: 'cli-other',
      path: '/other/cli',
      displayName: 'cli',
      executionHostId: 'runtime:old',
      upstream: { owner: 'oss', repo: 'cli' },
      projectGroupId: 'gpu',
      projectGroupOrder: 0
    })

    const repos = [apiRemote, web, infra, apiLocal, playground, ml, notes, cliDevbox, cliOther]
    const projects = buildSettingsProjectList(repos)
    const repoSections: SettingsProjectNavSection[] = projects.map((project) => ({
      id: `repo-${project.representativeRepoId}`,
      title: project.project.displayName,
      project
    }))

    const tree = buildSettingsProjectTree({
      repoSections,
      repos,
      projectGroups: [acme, services, oss, gpu, unsupportedFolderGroup],
      // Only `acme` and `gpu` are hook-supported; `unsupportedFolderGroup` gets no Scripts row.
      hookSettingsGroups: [acme, gpu]
    })

    const acmeScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(acme)!.id)
    const gpuScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(gpu)!.id)

    expect(flattenShape(tree)).toEqual([
      {
        group: 'acme',
        depth: 0,
        scripts: [acmeScriptsId],
        children: [
          { repo: 'web', id: 'repo-web', depth: 1 },
          { repo: 'infra', id: 'repo-infra', depth: 1 },
          {
            group: 'services',
            depth: 1,
            scripts: [],
            children: [{ repo: 'api', id: 'repo-api-local', depth: 2 }]
          }
        ]
      },
      {
        group: 'oss',
        depth: 0,
        scripts: [],
        children: [{ repo: 'cli', id: 'repo-cli-devbox', depth: 1 }]
      },
      { repo: 'playground', id: 'repo-playground', depth: 0 },
      {
        group: 'gpu',
        depth: 0,
        scripts: [gpuScriptsId],
        children: [{ repo: 'ml-jobs', id: 'repo-ml', depth: 1 }]
      },
      {
        group: 'legacy-remote',
        depth: 0,
        scripts: [],
        children: []
      },
      { repo: 'notes', id: 'repo-notes', depth: 0 }
    ])

    const ancestors = buildSettingsProjectGroupAncestors(tree)
    expect(ancestors.get(acmeScriptsId)).toEqual(['acme'])
    expect(ancestors.get('repo-api-local')).toEqual(['acme', 'services'])
    expect(ancestors.get(gpuScriptsId)).toEqual(['gpu'])
    expect(ancestors.get('repo-playground')).toBeUndefined()
  })

  it('preserves host-scoped Scripts pages when two hosts share a group ID, and picks local copy for same-ID repos', () => {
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
    const remoteOnlyGroup = makeGroup({
      id: 'remote-only',
      name: 'Remote Only',
      executionHostId: 'runtime:box',
      tabOrder: 1
    })

    // Same repo ID on remote and local hosts; remote appears first in catalog, local must win placement.
    const remoteTwin = makeRepo({
      id: 'app',
      path: '/remote/app',
      displayName: 'app',
      executionHostId: 'runtime:box',
      upstream: { owner: 'org', repo: 'app' },
      projectGroupId: 'remote-only'
    })
    const localTwin = makeRepo({
      id: 'app',
      path: '/local/app',
      displayName: 'app',
      upstream: { owner: 'org', repo: 'app' },
      projectGroupId: 'shared'
    })

    const repos = [remoteTwin, localTwin]
    const projects = buildSettingsProjectList(repos)
    const repoSections: SettingsProjectNavSection[] = projects.map((project) => ({
      id: `repo-${project.representativeRepoId}`,
      title: project.project.displayName,
      project
    }))

    const tree = buildSettingsProjectTree({
      repoSections,
      repos,
      projectGroups: [localGroup, remoteGroup, remoteOnlyGroup],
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
        children: []
      }
    ])

    const ancestors = buildSettingsProjectGroupAncestors(tree)
    expect(ancestors.get(localScriptsId)).toEqual(['shared'])
    expect(ancestors.get(remoteScriptsId)).toEqual(['shared'])
  })

  it('matches sidebar walkProjectGroupTree order in recent mode', () => {
    const group = makeGroup({ id: 'g', name: 'Group' })
    const repoA = makeRepo({
      id: 'a',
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
    const repoLastActivityAt = new Map([
      ['a', 100],
      ['b', 500]
    ])
    const projects = buildSettingsProjectList(repos)
    const repoSections: SettingsProjectNavSection[] = projects.map((project) => ({
      id: `repo-${project.representativeRepoId}`,
      title: project.project.displayName,
      project
    }))

    const tree = buildSettingsProjectTree({
      repoSections,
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
        folderCountByGroupId: new Map(),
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

    expect(sidebarIds).toEqual(['repo-b', 'repo-a'])
    expect(tree).toHaveLength(1)
    const groupNode = tree[0]
    expect(groupNode.kind).toBe('group')
    if (groupNode.kind === 'group') {
      expect(
        groupNode.children.map((child) => (child.kind === 'repo' ? child.section.id : ''))
      ).toEqual(sidebarIds)
    }
  })

  it('ignores hidden-host worktrees sharing a repo ID when collecting recent activity', () => {
    const repoA = makeRepo({ id: 'shared-id', path: '/tmp/alpha', displayName: 'alpha' })
    const repoB = makeRepo({ id: 'repo-b', path: '/tmp/beta', displayName: 'beta' })
    const worktreesByRepo = {
      'shared-id': [
        {
          id: 'wt-local',
          hostId: 'local' as const,
          isArchived: false,
          lastActivityAt: 100
        },
        {
          id: 'wt-hidden',
          hostId: 'ssh:hidden-peer' as const,
          isArchived: false,
          lastActivityAt: 9_999
        }
      ],
      'repo-b': [
        {
          id: 'wt-b',
          hostId: 'local' as const,
          isArchived: false,
          lastActivityAt: 500
        }
      ]
    }

    setProjectsHiddenHosts(new Set(['ssh:hidden-peer']))
    try {
      const activity = collectRepoLastActivityAt(
        [repoA, repoB],
        worktreesByRepo,
        NO_ACTIVITY_STAMPS
      )
      expect(activity.get('shared-id')).toBe(100)
      expect(activity.get('repo-b')).toBe(500)
    } finally {
      setProjectsHiddenHosts(new Set())
    }
  })

  it('clamps deep nesting indent to the sidebar depth cap', () => {
    expect(getSettingsProjectNavPaddingStart(20)).toBe(getSettingsProjectNavPaddingStart(6))
    expect(getSettingsProjectNavPaddingStart(2, 24)).toBe(getSettingsProjectNavPaddingStart(2) + 24)
  })
})
