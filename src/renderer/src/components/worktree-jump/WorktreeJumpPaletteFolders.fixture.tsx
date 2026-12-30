import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import { makeRepo, makeWorktree } from './worktree-jump-palette-test-fixtures'

const notesGroup: ProjectGroup = {
  id: 'notes',
  name: 'Notes',
  parentPath: '/work/notes',
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

export const projects = defineFixture({
  width: 900,
  store: {
    activeModal: 'worktree-palette',
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: null,
    showSleepingWorkspaces: true,
    repos: [{ ...makeRepo(), displayName: 'Example app' }],
    worktreesByRepo: {
      'repo-1': [makeWorktree('app-feature', 'App feature')]
    },
    projectGroups: [
      notesGroup,
      {
        ...notesGroup,
        id: 'remote-notes',
        name: 'Remote notes',
        parentPath: '/srv/notes',
        connectionId: 'example-server',
        executionHostId: 'ssh:example-server'
      }
    ],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'daily-notes',
        projectGroupId: 'notes',
        name: 'Daily notes',
        folderPath: '/work/notes/daily',
        executionHostId: 'local'
      }),
      makeFolderWorkspace({
        id: 'design-notes',
        projectGroupId: 'notes',
        name: 'Design notes',
        folderPath: '/work/notes/design',
        executionHostId: 'local'
      }),
      makeFolderWorkspace({
        id: 'server-notes',
        projectGroupId: 'remote-notes',
        name: 'Server notes',
        folderPath: '/srv/notes/server',
        connectionId: 'example-server',
        executionHostId: 'ssh:example-server'
      })
    ]
  },
  setup: () => stubBots([]),
  render: () => <WorktreeJumpPalette />,
  interact: async (frame) => {
    const doc = frame.ownerDocument
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const trigger = doc.querySelector<HTMLButtonElement>('button[aria-label="Filter results"]')
      if (trigger) {
        trigger.click()
        break
      }
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const projects = doc.querySelector<HTMLElement>('[cmdk-item][data-value="repository"]')
      if (projects) {
        projects.click()
        break
      }
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
})
