import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  resolveNativeChatFileLinkContextForOwner,
  type NativeChatFileLinkState
} from './native-chat-file-link-context'
import { resolveNativeChatFileLink } from './native-chat-file-link'

const WORKTREE_ID = 'repo-1::/tasks/improve-mobile-chat-ui/orca'
const TAB_ID = 'agent-session-tab-1'
const SESSION_ID = 'session-1'

function makeState(
  worktreeOverrides: Partial<Worktree> = {},
  launchDirectory?: string
): Omit<NativeChatFileLinkState, 'tabsByWorktree'> {
  const worktree: Worktree = {
    id: WORKTREE_ID,
    repoId: 'repo-1',
    path: '/tasks/improve-mobile-chat-ui/orca',
    head: 'abc123',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: 'improve-mobile-chat-ui',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...worktreeOverrides
  }
  return {
    repos: [],
    settings: useAppStore.getState().settings,
    projectGroups: [],
    folderWorkspaces: [],
    floatingWorkspacePath: null,
    detectedWorktreesByRepo: {},
    worktreesByRepo: { 'repo-1': [worktree] },
    unifiedTabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: TAB_ID,
          entityId: SESSION_ID,
          groupId: 'group-1',
          worktreeId: WORKTREE_ID,
          contentType: 'agent-session',
          label: 'Codex',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0,
          agentSessionAgent: 'codex'
        }
      ]
    },
    structuredSessionLaunchDirectoryByTabId: launchDirectory
      ? { [TAB_ID]: { sessionId: SESSION_ID, launchDirectory } }
      : {}
  }
}

describe('resolveNativeChatFileLinkContextForOwner', () => {
  it('uses the chat host when two hosts share a folder id', () => {
    const worktreeId = 'folder:shared'
    const tab = {
      ...makeState().unifiedTabsByWorktree![WORKTREE_ID]![0]!,
      worktreeId,
      executionHostId: 'local' as const
    }
    const state = {
      ...useAppStore.getState(),
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'shared',
          folderPath: '/local/shared',
          executionHostId: 'local'
        }),
        makeFolderWorkspace({
          id: 'shared',
          folderPath: '/remote/shared',
          executionHostId: 'runtime:env-1'
        })
      ],
      unifiedTabsByWorktree: { [worktreeId]: [tab] },
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'runtime:env-1' as const
    }
    expect(resolveNativeChatFileLinkContextForOwner(state, TAB_ID, worktreeId)).toMatchObject({
      worktreePath: '/local/shared',
      runtimeEnvironmentId: null
    })
  })

  it('resolves relative mockup HTML and image links from taskFolderRoot while keeping worktreePath as the checkout', () => {
    const context = resolveNativeChatFileLinkContextForOwner(
      makeState({ taskFolderRoot: '/tasks/improve-mobile-chat-ui' }),
      TAB_ID,
      WORKTREE_ID
    )
    expect(context).toMatchObject({
      worktreeId: WORKTREE_ID,
      worktreePath: '/tasks/improve-mobile-chat-ui/orca',
      pathBase: '/tasks/improve-mobile-chat-ui'
    })
    expect(
      resolveNativeChatFileLink('./mobile-chat-review/grouping.html', context)?.absolutePath
    ).toBe('/tasks/improve-mobile-chat-ui/mobile-chat-review/grouping.html')
    expect(
      resolveNativeChatFileLink('./mobile-chat-review/grouping.png', context)?.absolutePath
    ).toBe('/tasks/improve-mobile-chat-ui/mobile-chat-review/grouping.png')
    expect(resolveNativeChatFileLink('./orca/src/index.ts', context)?.absolutePath).toBe(
      '/tasks/improve-mobile-chat-ui/orca/src/index.ts'
    )
  })

  it('prefers an adopted sub-folder inside taskFolderRoot over taskFolderRoot', () => {
    const context = resolveNativeChatFileLinkContextForOwner(
      makeState(
        { taskFolderRoot: '/tasks/improve-mobile-chat-ui' },
        '/tasks/improve-mobile-chat-ui/orca-cloud/web'
      ),
      TAB_ID,
      WORKTREE_ID
    )
    expect(context?.pathBase).toBe('/tasks/improve-mobile-chat-ui/orca-cloud/web')
    expect(resolveNativeChatFileLink('./index.html', context)?.absolutePath).toBe(
      '/tasks/improve-mobile-chat-ui/orca-cloud/web/index.html'
    )
  })

  it('omits pathBase for a single-repo worktree with no taskFolderRoot', () => {
    const context = resolveNativeChatFileLinkContextForOwner(makeState(), TAB_ID, WORKTREE_ID)
    expect(context).toMatchObject({
      worktreeId: WORKTREE_ID,
      worktreePath: '/tasks/improve-mobile-chat-ui/orca'
    })
    expect(context?.pathBase).toBeUndefined()
  })
})
