import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { createNativeChatImageRuntimeContextSelector } from '../../media/images/native-chat-image-runtime-context'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  createNativeChatFileLinkContextSelector,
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

it('routes a tabless worker to its paired host when the active workspace has the same id', () => {
  const workspaceId = 'folder:twin'
  const pairedHost = 'runtime:paired'
  const state = {
    ...useAppStore.getInitialState(),
    activeWorktreeId: workspaceId,
    activeWorkspaceExecutionHostId: 'local' as const,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'twin', folderPath: '/local/twin', executionHostId: 'local' }),
      makeFolderWorkspace({ id: 'twin', folderPath: '/remote/twin', executionHostId: pairedHost })
    ],
    runtimeEnvironments: [runtimeEnvironment('paired', 'paired-runtime', 7)],
    runtimeEnvironmentCatalogHydrated: true
  }
  expect(createNativeChatFileLinkContextSelector('', workspaceId, pairedHost)(state)).toMatchObject(
    {
      worktreePath: '/remote/twin',
      runtimeEnvironmentId: 'paired'
    }
  )
  expect(
    createNativeChatImageRuntimeContextSelector('', workspaceId, pairedHost)(state)
  ).toMatchObject({
    worktreePath: '/remote/twin',
    target: { kind: 'environment', environmentId: 'paired' },
    expectedEnvironmentPairingRevision: 7
  })
  expect(
    createNativeChatFileLinkContextSelector('', workspaceId, 'runtime:missing')(state)
  ).toBeNull()
  expect(
    createNativeChatImageRuntimeContextSelector('', workspaceId, 'runtime:missing')(state)
  ).toBeNull()
})
