import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { TaskFolderMemberCheckout } from '../../../../../shared/project/task-folder/task-folder-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import { FolderWorkspaceNestedReposSection } from './FolderWorkspaceNestedReposSection'

const SNAPSHOT: MultiRepoWorkspaceStatusSnapshot = {
  workspaceRoot: '/tmp/task-folder',
  repositories: [
    {
      rootPath: '/tmp/task-folder/repo-a',
      relativePath: 'repo-a',
      displayName: 'repo-a',
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: []
    }
  ],
  totalChangedFiles: 0,
  scannedAt: 0
}

const MEMBER: TaskFolderMemberCheckout = {
  memberId: 'repo-a',
  displayName: 'repo-a',
  kind: 'git',
  sourcePath: '/tmp/repo-a',
  checkoutPath: '/tmp/task-folder/repo-a',
  relativePath: 'repo-a'
}

function folderWorkspace(taskFolderMembers?: TaskFolderMemberCheckout[]): FolderWorkspace {
  return {
    id: 'folder-workspace',
    projectGroupId: 'project-group',
    name: 'Task folder',
    folderPath: '/tmp/task-folder',
    ...(taskFolderMembers ? { taskFolderMembers } : {}),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function Panel({ folder }: { folder: FolderWorkspace }): React.JSX.Element {
  return (
    <div className="w-[340px] space-y-2 bg-background p-2">
      <FolderWorkspaceNestedReposSection folderWorkspace={folder} refreshTick={0} />
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground">
        Attached worktree card
      </div>
    </div>
  )
}

function fixture(folder: FolderWorkspace) {
  return defineFixture({
    width: 360,
    setup: () => {
      // Why assign the namespace: a missing web namespace is a fresh fallback proxy on every read.
      Object.assign(window.api, {
        projects: { getMultiRepoStatus: () => Promise.resolve(SNAPSHOT) }
      })
    },
    render: () => <Panel folder={folder} />
  })
}

export const plainFolder = fixture(folderWorkspace())
export const multiRepoTaskFolder = fixture(folderWorkspace([MEMBER]))
