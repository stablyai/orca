import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { ProjectMembersSection } from './ProjectMembersSection'

const primaryRepo: Repo = {
  id: 'repo-web',
  path: '/home/dev/code/acme-web',
  displayName: 'acme-web',
  badgeColor: '#3b82f6',
  addedAt: 1
}

const apiRepo: Repo = {
  id: 'repo-api',
  path: '/home/dev/code/acme-api',
  displayName: 'acme-api',
  badgeColor: '#10b981',
  addedAt: 2
}

const baseProject: Project = {
  id: 'proj-acme',
  displayName: 'Acme Platform',
  badgeColor: '#3b82f6',
  members: [
    { id: 'member-web', displayName: 'acme-web', kind: 'git', repoId: 'repo-web' },
    { id: 'member-api', displayName: 'acme-api', kind: 'git', repoId: 'repo-api' }
  ],
  sourceRepoIds: ['repo-web', 'repo-api'],
  createdAt: 1,
  updatedAt: 1
}

const baseStore = {
  repos: [primaryRepo, apiRepo],
  projects: [baseProject],
  worktreesByRepo: {
    'repo-web': [
      {
        id: 'repo-web::/home/dev/orca/workspaces/task-1/acme-web',
        repoId: 'repo-web',
        path: '/home/dev/orca/workspaces/task-1/acme-web',
        head: 'abc1234',
        branch: 'feat/task-1',
        isBare: false,
        isMainWorktree: false,
        taskFolderRoot: '/home/dev/orca/workspaces/task-1',
        taskFolderMembers: [
          {
            memberId: 'member-web',
            displayName: 'acme-web',
            kind: 'git' as const,
            sourcePath: primaryRepo.path,
            checkoutPath: '/home/dev/orca/workspaces/task-1/acme-web',
            relativePath: 'acme-web',
            repoId: 'repo-web'
          },
          {
            memberId: 'member-api',
            displayName: 'acme-api',
            kind: 'git' as const,
            sourcePath: apiRepo.path,
            checkoutPath: '/home/dev/orca/workspaces/task-1/acme-api',
            relativePath: 'acme-api',
            repoId: 'repo-api'
          }
        ],
        displayName: 'task-1',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1
      }
    ]
  }
}

export const defaultTaskRoot = defineFixture({
  width: 680,
  store: baseStore,
  render: () => (
    <div className="bg-background p-6">
      <ProjectMembersSection
        repo={primaryRepo}
        project={baseProject}
        updateProject={() => {}}
        forceVisible
      />
    </div>
  )
})

export const openPicker = defineFixture({
  width: 680,
  store: {
    ...baseStore,
    projects: [{ ...baseProject, config: { agentCwd: 'acme-api' } }]
  },
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[role="combobox"]')?.click()
  },
  render: () => (
    <div className="bg-background p-6 pb-40">
      <ProjectMembersSection
        repo={primaryRepo}
        project={{ ...baseProject, config: { agentCwd: 'acme-api' } }}
        updateProject={() => {}}
        forceVisible
      />
    </div>
  )
})

export const selectedRepo = defineFixture({
  width: 680,
  store: {
    ...baseStore,
    projects: [{ ...baseProject, config: { agentCwd: 'acme-api' } }]
  },
  render: () => (
    <div className="bg-background p-6">
      <ProjectMembersSection
        repo={primaryRepo}
        project={{ ...baseProject, config: { agentCwd: 'acme-api' } }}
        updateProject={() => {}}
        forceVisible
      />
    </div>
  )
})
