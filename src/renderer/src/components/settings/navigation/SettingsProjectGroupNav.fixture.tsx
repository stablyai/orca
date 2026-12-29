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

const group = (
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

const repo = (overrides: Partial<Repo> & Pick<Repo, 'id' | 'path' | 'displayName'>): Repo => ({
  badgeColor: '',
  addedAt: 0,
  ...overrides
})

const seededGroups: ProjectGroup[] = [
  group({
    id: 'acme',
    name: 'Acme',
    parentPath: '/code/acme',
    createdFrom: 'folder-scan',
    rootProjectOrder: 0
  }),
  group({ id: 'services', name: 'Services', parentGroupId: 'acme' }),
  group({ id: 'oss', name: 'Open source', tabOrder: 1, rootProjectOrder: 2000 }),
  group({
    id: 'gpu',
    name: 'GPU box',
    parentPath: '/srv/src',
    executionHostId: 'runtime:devbox',
    createdFrom: 'folder-scan',
    tabOrder: 2,
    rootProjectOrder: 5000
  })
]

const seededRepos: Repo[] = [
  repo({
    id: 'web',
    path: '/code/acme/web',
    displayName: 'web',
    badgeColor: '#a855f7',
    projectGroupId: 'acme'
  }),
  repo({
    id: 'api-1',
    path: '/code/acme/api',
    displayName: 'api',
    badgeColor: '#3b82f6',
    upstream: { owner: 'acme', repo: 'api' },
    projectGroupId: 'services'
  }),
  repo({
    id: 'api-2',
    path: '/scratch/api-review',
    displayName: 'api',
    badgeColor: '#3b82f6',
    upstream: { owner: 'acme', repo: 'api' }
  }),
  repo({
    id: 'playground',
    path: '/code/playground',
    displayName: 'playground',
    badgeColor: '#64748b'
  }),
  repo({
    id: 'cli',
    path: '/code/oss/cli',
    displayName: 'cli',
    badgeColor: '#ec4899',
    projectGroupId: 'oss'
  }),
  repo({
    id: 'ml',
    path: '/srv/src/ml-jobs',
    displayName: 'ml-jobs',
    badgeColor: '#14b8a6',
    connectionId: 'devbox',
    projectGroupId: 'gpu'
  }),
  repo({ id: 'notes', path: '/Documents/notes', displayName: 'notes', kind: 'folder' })
]

const acmeScriptsId = getSettingsGroupSectionId(projectGroupHookOwner(seededGroups[0])!.id)
const projects = buildSettingsProjectList(seededRepos)
const repoById = new Map(seededRepos.map((item) => [item.id, item]))

function SeededSettingsSidebar({
  activeSectionId = 'repo-api-1'
}: {
  activeSectionId?: string
}): React.JSX.Element {
  const repoSections: SettingsProjectNavSection[] = projects.map((project) => {
    const item = repoById.get(project.representativeRepoId)
    return {
      id: `repo-${project.representativeRepoId}`,
      title: project.project.displayName,
      project,
      badgeColor: item?.badgeColor,
      repoIcon: item?.repoIcon,
      upstream: item?.upstream,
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
    ...repoSections.map((section) => ({
      id: section.id,
      title: section.title,
      description: section.title,
      icon: SlidersHorizontal,
      searchEntries: [],
      group: 'repositories' as const
    }))
  ]
  return (
    <div className="h-[860px] flex">
      <SettingsSidebar
        settings={null}
        activeSectionId={activeSectionId}
        pageGroups={[
          {
            id: 'workspace',
            title: 'Workspace',
            pages: [
              {
                id: 'terminal',
                title: 'Terminal',
                icon: Terminal,
                members: [{ id: 'terminal', title: 'Terminal', icon: Terminal }],
                children: []
              }
            ]
          }
        ]}
        pageRows={[]}
        repoSections={repoSections}
        projectTree={projectTree}
        searchCandidates={buildSettingsSearchResults(navSections, () => undefined)}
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
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Open source'))
      ?.click()
  }
})

export const searchFindsRepoInCollapsedGroup = defineFixture({
  width: 280,
  store: seededStore,
  render: () => <SeededSettingsSidebar activeSectionId="terminal" />,
  interact: async (frame) => {
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Acme'))
      ?.click()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    useAppStore.getState().setSettingsSearchQuery('api')
  }
})
