import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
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

  it('opens the files a moved chat names in its folder on the WSL host', () => {
    const oldId = 'repo-1::Q:\\dev\\repo-1'
    const environment: PublicKnownRuntimeEnvironment = {
      ...runtimeEnvironment('wsl-ubuntu', 'rt-1', 1),
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
    }
    const context = resolveNativeChatFileLinkContextForOwner(
      {
        ...makeState(),
        worktreesByRepo: {},
        runtimeEnvironments: [environment],
        wslMovedProjects: [
          {
            kind: 'repo',
            id: 'repo-1',
            displayName: 'repo-1',
            path: 'Q:\\dev\\repo-1',
            distro: 'Ubuntu',
            mappedDrives: [{ letter: 'Q', share: '\\\\wsl.localhost\\Ubuntu\\home' }]
          }
        ]
      },
      TAB_ID,
      oldId
    )
    expect(context).toMatchObject({
      worktreeId: 'repo-1::/home/dev/repo-1',
      worktreePath: '/home/dev/repo-1',
      runtimeEnvironmentId: 'wsl-ubuntu'
    })
    const pathOf = (href: string) => resolveNativeChatFileLink(href, context)?.absolutePath
    expect(pathOf('src/a.ts:3')).toBe('/home/dev/repo-1/src/a.ts')
    expect(pathOf('Q:\\dev\\repo-1\\src\\a.ts')).toBe('/home/dev/repo-1/src/a.ts')
    expect(pathOf('\\\\wsl.localhost\\Ubuntu\\tmp\\a.log')).toBe('/tmp/a.log')
    expect(pathOf('C:\\Users\\dev\\a.log')).toBe('/mnt/c/Users/dev/a.log')
  })
})
