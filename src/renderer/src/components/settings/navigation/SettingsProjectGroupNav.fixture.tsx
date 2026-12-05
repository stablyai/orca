import { SlidersHorizontal, Terminal } from 'lucide-react'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSidebar } from './SettingsSidebar'
import { buildSettingsProjectList } from './settings-project-list'
import { buildSettingsSearchResults } from './settings-search-results'
import type { SettingsNavSection } from './settings-navigation-types'
import { buildSettingsProjectTree, getSettingsGroupSectionId } from './settings-project-tree'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'

const seededGroups: ProjectGroup[] = [
  {
    id: 'acme',
    name: 'Acme',
    parentPath: '/code/acme',
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    rootProjectOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'services',
    name: 'Services',
    parentPath: null,
    parentGroupId: 'acme',
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'oss',
    name: 'Open source',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 1,
    rootProjectOrder: 2000,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  },
  {
    id: 'gpu',
    name: 'GPU box',
    parentPath: '/srv/src',
    parentGroupId: null,
    executionHostId: 'runtime:devbox',
    createdFrom: 'folder-scan',
    tabOrder: 2,
    rootProjectOrder: 6500,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  }
]

const seededRepos: Repo[] = [
  {
    id: 'web',
    path: '/code/acme/web',
    displayName: 'web',
    badgeColor: '#a855f7',
    addedAt: 0,
    projectGroupId: 'acme',
    projectGroupOrder: 0
  },
  {
    id: 'infra',
    path: '/code/acme/infra',
    displayName: 'infra',
    badgeColor: '#22c55e',
    addedAt: 0,
    projectGroupId: 'acme',
    projectGroupOrder: 1
  },
  {
    id: 'api-1',
    path: '/code/acme/api',
    displayName: 'api',
    badgeColor: '#3b82f6',
    addedAt: 0,
    upstream: { owner: 'acme', repo: 'api' },
    projectGroupId: 'services',
    projectGroupOrder: 0
  },
  {
    id: 'api-2',
    path: '/scratch/api-review',
    displayName: 'api',
    badgeColor: '#3b82f6',
    addedAt: 0,
    upstream: { owner: 'acme', repo: 'api' }
  },
  {
    id: 'api-3',
    path: '/home/dev/src/api',
    displayName: 'api',
    badgeColor: '#3b82f6',
    addedAt: 0,
    connectionId: 'devbox',
    upstream: { owner: 'acme', repo: 'api' },
    projectGroupId: 'gpu'
  },
  {
    id: 'billing',
    path: '/code/acme/billing',
    displayName: 'billing',
    badgeColor: '#eab308',
    addedAt: 0,
    projectGroupId: 'services',
    projectGroupOrder: 1
  },
  {
    id: 'playground',
    path: '/code/playground',
    displayName: 'playground',
    badgeColor: '#64748b',
    addedAt: 0
  },
  {
    id: 'docs',
    path: '/code/oss/docs-site',
    displayName: 'docs-site',
    badgeColor: '#f97316',
    addedAt: 0,
    projectGroupId: 'oss',
    projectGroupOrder: 0
  },
  {
    id: 'cli-1',
    path: '/code/oss/cli',
    displayName: 'cli',
    badgeColor: '#ec4899',
    addedAt: 0,
    upstream: { owner: 'oss', repo: 'cli' },
    projectGroupId: 'oss',
    projectGroupOrder: 1
  },
  {
    id: 'cli-2',
    path: '/home/dev/work/cli',
    displayName: 'cli',
    badgeColor: '#ec4899',
    addedAt: 0,
    connectionId: 'devbox',
    upstream: { owner: 'oss', repo: 'cli' }
  },
  {
    id: 'ml',
    path: '/srv/src/ml-jobs',
    displayName: 'ml-jobs',
    badgeColor: '#14b8a6',
    addedAt: 0,
    connectionId: 'devbox',
    projectGroupId: 'gpu',
    projectGroupOrder: 0
  },
  {
    id: 'notes',
    path: '/Documents/notes',
    displayName: 'notes',
    badgeColor: '',
    kind: 'folder',
    addedAt: 0
  }
]

const acmeScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(seededGroups[0])!.id)
const gpuScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(seededGroups[3])!.id)

const projects = buildSettingsProjectList(seededRepos)
const repoById = new Map(seededRepos.map((repo) => [repo.id, repo]))

function buildFixtureSidebarData(activeSectionId: string) {
  const repoSections: SettingsProjectNavSection[] = projects.map((project) => {
    const repo = repoById.get(project.representativeRepoId)
    return {
      id: `repo-${project.representativeRepoId}`,
      title: project.project.displayName,
      project,
      badgeColor: repo?.badgeColor,
      repoIcon: repo?.repoIcon,
      upstream: repo?.upstream,
      activeCheckout:
        activeSectionId === `repo-${project.representativeRepoId}` ? project.setups[1] : undefined
    }
  })
  const projectTree = buildSettingsProjectTree({
    repoSections,
    repos: seededRepos,
    projectGroups: seededGroups,
    hookSettingsGroups: [seededGroups[0], seededGroups[3]]
  })
  const navSections: SettingsNavSection[] = [
    {
      id: 'terminal',
      title: 'Terminal',
      description: 'Terminal settings',
      icon: Terminal,
      searchEntries: [],
      group: 'interface'
    },
    {
      id: acmeScriptsId,
      title: 'Acme',
      description: '/code/acme',
      icon: SlidersHorizontal,
      searchEntries: [{ title: 'Setup script' }],
      group: 'repositories'
    },
    {
      id: gpuScriptsId,
      title: 'GPU box (devbox)',
      description: '/srv/src',
      icon: SlidersHorizontal,
      searchEntries: [{ title: 'Setup script' }],
      group: 'repositories'
    },
    ...repoSections.map((section) => ({
      id: section.id,
      title: section.title,
      description: section.title,
      icon: SlidersHorizontal,
      searchEntries: [],
      group: 'repositories'
    }))
  ]
  return {
    repoSections,
    projectTree,
    searchCandidates: buildSettingsSearchResults(navSections, () => undefined)
  }
}

function SeededSettingsSidebar({
  activeSectionId = 'repo-api-1'
}: {
  activeSectionId?: string
}): React.JSX.Element {
  const { repoSections, projectTree, searchCandidates } = buildFixtureSidebarData(activeSectionId)
  return (
    <div className="h-[860px] flex">
      <SettingsSidebar
        settings={null}
        activeSectionId={activeSectionId}
        generalGroups={[
          {
            id: 'interface',
            title: 'Interface',
            sections: [{ id: 'terminal', title: 'Terminal', icon: Terminal }]
          }
        ]}
        repoSections={repoSections}
        projectTree={projectTree}
        searchCandidates={searchCandidates}
        onBack={() => {}}
        onSelectSection={() => {}}
        onOpenSearchResult={() => {}}
      />
    </div>
  )
}

const seededStore = {
  runtimeEnvironments: [
    {
      id: 'devbox',
      name: 'devbox',
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: null,
      runtimeId: null,
      preferredEndpointId: 'ep-devbox',
      endpoints: []
    }
  ],
  sshTargetLabels: new Map([['devbox', 'devbox']])
}

export const groupedTree = defineFixture({
  width: 280,
  store: seededStore,
  render: () => <SeededSettingsSidebar activeSectionId="repo-api-1" />,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Show checkouts for api"]')?.click()
  }
})

export const scriptsActiveAndCollapsedGroup = defineFixture({
  width: 280,
  store: seededStore,
  render: () => <SeededSettingsSidebar activeSectionId={acmeScriptsId} />,
  interact: async (frame) => {
    const buttons = [...frame.querySelectorAll<HTMLButtonElement>('button')]
    buttons.find((button) => button.textContent?.includes('Open source'))?.click()
  }
})

export const searchFindsRepoInCollapsedGroup = defineFixture({
  width: 280,
  store: seededStore,
  render: () => <SeededSettingsSidebar activeSectionId="terminal" />,
  interact: async (frame) => {
    const buttons = [...frame.querySelectorAll<HTMLButtonElement>('button')]
    buttons.find((button) => button.textContent?.includes('Acme'))?.click()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    useAppStore.getState().setSettingsSearchQuery('api')
  }
})
