import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { NativeChatComposerDetails } from './NativeChatComposerDetails'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { stubBots } from '../../../../component-fixtures/fixture-bots'

const threadHomeGroup: ProjectGroup = {
  id: 'thread-home-preview',
  name: 'Home',
  parentPath: '/preview/orca-thread-home',
  parentGroupId: null,
  createdFrom: 'thread-home' as const,
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

const threadHomeFolder: FolderWorkspace = {
  id: 'thread-home-folder',
  projectGroupId: threadHomeGroup.id,
  name: 'Home',
  folderPath: '/preview/orca-thread-home',
  executionHostId: 'local',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
}

const threadHomeWorkspaceId = folderWorkspaceKey(threadHomeFolder.id)

function threadPickerWorktree(repoId: string, displayName: string, branch: string): Worktree {
  return {
    id: `${repoId}::${branch}`,
    repoId,
    hostId: 'local',
    instanceId: `${repoId}-instance`,
    path: `/preview/${repoId}/${branch}`,
    displayName,
    branch,
    head: 'a1b2c3d4e5f6',
    isBare: false,
    isMainWorktree: true,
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
}

const threadPickerRepos: Repo[] = [
  {
    id: 'thread-picker-orca',
    path: '/preview/orca',
    displayName: 'orca',
    badgeColor: '',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local'
  },
  {
    id: 'thread-picker-orca-web',
    path: '/preview/orca-web',
    displayName: 'orca-web',
    badgeColor: '',
    addedAt: 1,
    kind: 'git',
    executionHostId: 'local'
  }
]

const threadPickerWorktrees: Record<string, Worktree[]> = {
  'thread-picker-orca': [
    threadPickerWorktree('thread-picker-orca', 'main', 'main'),
    threadPickerWorktree('thread-picker-orca', 'feature/thread-picker', 'feature/thread-picker')
  ],
  'thread-picker-orca-web': [threadPickerWorktree('thread-picker-orca-web', 'main', 'main')]
}

function pickerFixture(paneWidth?: number, detailsVisible = true) {
  const picker = defineFixture({
    ...(paneWidth ? {} : { width: 760 }),
    store: {
      repos: threadPickerRepos,
      worktreesByRepo: threadPickerWorktrees,
      folderWorkspaces: [threadHomeFolder],
      projectGroups: [threadHomeGroup],
      activeWorktreeId: threadHomeWorkspaceId,
      activeWorkspaceExecutionHostId: 'local',
      unifiedTabsByWorktree: {
        [threadHomeWorkspaceId]: [
          {
            id: 'composer-thread-home-tab',
            entityId: 'composer-thread-home-session',
            contentType: 'agent-session',
            agentSessionAgent: 'claude',
            worktreeId: threadHomeWorkspaceId,
            groupId: 'preview',
            executionHostId: 'local',
            label: 'New thread',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      }
    },
    setup: () => {
      stubBots([])
      useAppStore.setState((state) => ({
        settings: {
          ...getDefaultSettings('/home/fixture'),
          ...state.settings,
          machineName: '',
          nativeChatComposerDetails: detailsVisible
        }
      }))
    },
    render: () => {
      const workspace = (
        <div className="native-chat-appearance bg-background py-3">
          {detailsVisible ? (
            <NativeChatComposerWorkspace terminalTabId="composer-thread-home-tab" />
          ) : (
            <NativeChatComposerDetails terminalTabId="composer-thread-home-tab" />
          )}
        </div>
      )
      return paneWidth ? <div style={{ width: paneWidth }}>{workspace}</div> : workspace
    },
    interact: async (frame) => {
      const label = translate('threads.pickProjectBranch', 'Choose project and branch…')
      const trigger = frame.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
      if (!trigger) {
        throw new Error('The thread home destination picker must be present')
      }
      trigger.click()
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
  return picker
}

export const threadHomePicker = pickerFixture()
export const threadHomePicker320 = pickerFixture(320)
export const threadHomePicker390 = pickerFixture(390)
export const threadHomePicker720 = pickerFixture(720)
export const threadHomePickerDetailsHidden = pickerFixture(760, false)
