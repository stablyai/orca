import { describe, expect, it } from 'vitest'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type {
  Tab,
  TabContentType
} from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionHostSnapshots } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '@/lib/workspace/persistence/workspace-session-host-hydration'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { acceptedAgentStatuses } from '../../agent-status/status-ownership/accepted-agent-statuses'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import type { OpenFile } from '../../editor/types/open-file'

const ENV_A = 'env-host-a'
const ENV_B = 'env-host-b'
const HOST_A: ExecutionHostId = `runtime:${ENV_A}`
const HOST_B: ExecutionHostId = `runtime:${ENV_B}`
const FOLDER_ID = 'aaaa1111-bbbb-4ccc-8ddd-eeee22223333'
const FOLDER_KEY = folderWorkspaceKey(FOLDER_ID)
const TWIN_WT = 'repo-shared::/work/worker-1'
const ONLY_A_WT = 'repo-shared::/work/worker-only-a'
const NOW = 1_700_000_000_000

function makeFolder(
  id: string,
  executionHostId?: ExecutionHostId | null,
  projectGroupId = 'group-1'
): FolderWorkspace {
  return {
    id,
    projectGroupId,
    name: `Folder ${id}`,
    folderPath: `/folders/${id}`,
    ...(executionHostId !== undefined ? { executionHostId } : {}),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW
  }
}

function makeRepo(id: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#fff',
    worktreeBasePath: '/work',
    addedAt: NOW,
    executionHostId
  }
}

function makeWorktree(id: string, repoId: string, hostId?: ExecutionHostId): Worktree {
  return {
    id,
    repoId,
    path: id.split('::')[1] ?? `/work/${id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW,
    ...(hostId ? { hostId } : {})
  }
}

function makeDetectedWorktree(
  id: string,
  repoId: string,
  hostId?: ExecutionHostId
): DetectedWorktree {
  return {
    ...makeWorktree(id, repoId, hostId),
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

function makeAgentStatus(paneKey: string, state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    state,
    prompt: '',
    updatedAt: NOW,
    stateStartedAt: NOW,
    agentType: 'claude',
    paneKey,
    stateHistory: [{ state, prompt: '', startedAt: NOW }]
  }
}

function emptySession(overrides: Partial<WorkspaceSessionState> = {}): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ...overrides
  }
}

function makeRemoteTab(id: string, worktreeId: string, handle: string, envId: string) {
  return makeTab({ id, worktreeId, ptyId: toRemoteRuntimePtyId(handle, envId) })
}

function makeUnifiedTab(
  id: string,
  worktreeId: string,
  contentType: TabContentType,
  entityId: string,
  groupId: string,
  executionHostId?: ExecutionHostId
): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId,
    ...(executionHostId ? { executionHostId } : {}),
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  }
}

function makeUnifiedTabs(
  worktreeId: string,
  groupId: string,
  specs: readonly (readonly [string, TabContentType, string, ExecutionHostId?])[]
): Tab[] {
  return specs.map(([id, contentType, entityId, hostId]) =>
    makeUnifiedTab(id, worktreeId, contentType, entityId, groupId, hostId)
  )
}

function makeBrowser(
  workspaceId: string,
  pageId: string,
  worktreeId: string,
  browserRuntimeEnvironmentId?: string | null,
  extra?: Partial<BrowserPage>
): { workspace: BrowserWorkspace; page: BrowserPage } {
  const base = {
    url: `https://example.com/${pageId}`,
    title: pageId,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW
  }
  const page: BrowserPage = {
    id: pageId,
    workspaceId,
    worktreeId,
    ...base,
    ...(browserRuntimeEnvironmentId !== undefined ? { browserRuntimeEnvironmentId } : {}),
    ...extra
  }
  return {
    page,
    workspace: { id: workspaceId, worktreeId, activePageId: pageId, pageIds: [pageId], ...base }
  }
}

function makeOpenFile(
  id: string,
  worktreeId: string,
  mode: OpenFile['mode'],
  runtimeEnvironmentId?: string | null,
  extra?: Partial<OpenFile>
): OpenFile {
  return {
    id,
    filePath: `/repo/${id}.md`,
    relativePath: `${id}.md`,
    worktreeId,
    language: 'markdown',
    isDirty: false,
    mode,
    ...(runtimeEnvironmentId !== undefined ? { runtimeEnvironmentId } : {}),
    ...extra
  }
}

function seedTwinServerState(store: ReturnType<typeof createTestStore>) {
  const groupFolder = 'group-folder'
  const groupTwin = 'group-twin'
  const groupOnlyA = 'group-only-a'

  const browserAServer = makeBrowser('bws-a-server', 'page-a-server', FOLDER_KEY, ENV_A)
  const browserAClient = makeBrowser('bws-a-client', 'page-a-client', FOLDER_KEY, ENV_A, {
    remoteBrowserPageId: 'page-a-client',
    remoteBrowserPageClientHosted: true
  })
  const browserB = makeBrowser('bws-b-folder', 'page-b-folder', FOLDER_KEY, ENV_B)
  const browserATwin = makeBrowser('bws-a-twin', 'page-a-twin', TWIN_WT, ENV_A)
  const browserBTwin = makeBrowser('bws-b-twin', 'page-b-twin', TWIN_WT, ENV_B)
  const browserAOnly = makeBrowser('bws-a-only', 'page-a-only', ONLY_A_WT, ENV_A)

  const openFiles: OpenFile[] = [
    makeOpenFile('file-a-edit', FOLDER_KEY, 'edit', ENV_A),
    makeOpenFile('file-a-md-preview', FOLDER_KEY, 'markdown-preview', ENV_A, {
      markdownPreviewSourceFileId: 'file-a-edit'
    }),
    makeOpenFile('file-a-diff', FOLDER_KEY, 'diff', ENV_A),
    makeOpenFile('file-a-conflict', FOLDER_KEY, 'conflict-review', ENV_A),
    makeOpenFile('file-a-checks', FOLDER_KEY, 'check-details', ENV_A),
    makeOpenFile('file-a-graph', FOLDER_KEY, 'git-graph', ENV_A),
    makeOpenFile('file-b-edit', FOLDER_KEY, 'edit', ENV_B),
    makeOpenFile('file-a-twin', TWIN_WT, 'edit', ENV_A),
    makeOpenFile('file-b-twin', TWIN_WT, 'edit', ENV_B)
  ]

  const folderUnifiedTabs = makeUnifiedTabs(FOLDER_KEY, groupFolder, [
    ['term-a-folder', 'terminal', 'term-a-folder', HOST_A],
    ['chat-a-folder', 'agent-session', 'sess-a-folder', HOST_A],
    ['bws-tab-a-server', 'browser', 'bws-a-server', HOST_A],
    // bws-a-client intentionally has no unified tab (restored/page-only browser workspace owned by ENV_A).
    ['editor-a-edit', 'editor', 'file-a-edit', HOST_A],
    ['editor-a-preview', 'editor', 'file-a-md-preview', HOST_A],
    ['editor-a-diff', 'diff', 'file-a-diff', HOST_A],
    ['editor-a-conflict', 'conflict-review', 'file-a-conflict', HOST_A],
    ['editor-a-checks', 'check-details', 'file-a-checks', HOST_A],
    ['editor-a-graph', 'git-graph', 'file-a-graph', HOST_A],
    ['sim-a-folder', 'simulator', 'sim-a-1', HOST_A],
    ['room-a-folder', 'room', 'room-a-1', HOST_A],
    ['term-b-folder', 'terminal', 'term-b-folder', HOST_B],
    ['chat-b-folder', 'agent-session', 'sess-b-folder', HOST_B],
    ['bws-tab-b-folder', 'browser', 'bws-b-folder', HOST_B],
    ['editor-b-edit', 'editor', 'file-b-edit', HOST_B]
  ])

  const twinUnifiedTabs = makeUnifiedTabs(TWIN_WT, groupTwin, [
    ['term-a-twin', 'terminal', 'term-a-twin', HOST_A],
    ['chat-a-twin', 'agent-session', 'sess-a-twin', HOST_A],
    ['bws-tab-a-twin', 'browser', 'bws-a-twin', HOST_A],
    ['editor-a-twin', 'editor', 'file-a-twin', HOST_A],
    ['term-b-twin', 'terminal', 'term-b-twin', HOST_B],
    ['chat-b-twin', 'agent-session', 'sess-b-twin', HOST_B],
    ['bws-tab-b-twin', 'browser', 'bws-b-twin', HOST_B],
    ['editor-b-twin', 'editor', 'file-b-twin', HOST_B]
  ])

  const onlyAUnifiedTabs = makeUnifiedTabs(ONLY_A_WT, groupOnlyA, [
    ['term-a-only', 'terminal', 'term-a-only', HOST_A],
    ['bws-tab-a-only', 'browser', 'bws-a-only', HOST_A]
  ])

  seedStore(store, {
    repos: [makeRepo('repo-shared', HOST_A), makeRepo('repo-shared', HOST_B)],
    folderWorkspaces: [makeFolder(FOLDER_ID, HOST_A), makeFolder(FOLDER_ID, HOST_B)],
    worktreesByRepo: {
      'repo-shared': [
        makeWorktree(TWIN_WT, 'repo-shared', HOST_A),
        makeWorktree(TWIN_WT, 'repo-shared', HOST_B),
        makeWorktree(ONLY_A_WT, 'repo-shared', HOST_A)
      ]
    },
    detectedWorktreesByRepo: {
      'repo-shared': {
        repoId: 'repo-shared',
        authoritative: true,
        source: 'git',
        worktrees: [
          makeDetectedWorktree(TWIN_WT, 'repo-shared', HOST_A),
          makeDetectedWorktree(TWIN_WT, 'repo-shared', HOST_B),
          makeDetectedWorktree(ONLY_A_WT, 'repo-shared', HOST_A)
        ]
      }
    },
    tabsByWorktree: {
      [FOLDER_KEY]: [
        makeRemoteTab('term-a-folder', FOLDER_KEY, 'pty-a1', ENV_A),
        makeRemoteTab('term-b-folder', FOLDER_KEY, 'pty-b1', ENV_B)
      ],
      [TWIN_WT]: [
        makeRemoteTab('term-a-twin', TWIN_WT, 'pty-a2', ENV_A),
        makeRemoteTab('term-b-twin', TWIN_WT, 'pty-b2', ENV_B)
      ],
      [ONLY_A_WT]: [makeRemoteTab('term-a-only', ONLY_A_WT, 'pty-a3', ENV_A)]
    },
    unifiedTabsByWorktree: {
      [FOLDER_KEY]: folderUnifiedTabs,
      [TWIN_WT]: twinUnifiedTabs,
      [ONLY_A_WT]: onlyAUnifiedTabs
    },
    groupsByWorktree: {
      [FOLDER_KEY]: [
        {
          id: groupFolder,
          worktreeId: FOLDER_KEY,
          activeTabId: 'chat-a-folder',
          tabOrder: folderUnifiedTabs.map((tab) => tab.id)
        }
      ],
      [TWIN_WT]: [
        {
          id: groupTwin,
          worktreeId: TWIN_WT,
          activeTabId: 'chat-a-twin',
          tabOrder: twinUnifiedTabs.map((tab) => tab.id)
        }
      ],
      [ONLY_A_WT]: [
        {
          id: groupOnlyA,
          worktreeId: ONLY_A_WT,
          activeTabId: 'term-a-only',
          tabOrder: onlyAUnifiedTabs.map((tab) => tab.id)
        }
      ]
    },
    layoutByWorktree: {
      [FOLDER_KEY]: { type: 'leaf', groupId: groupFolder },
      [TWIN_WT]: { type: 'leaf', groupId: groupTwin },
      [ONLY_A_WT]: { type: 'leaf', groupId: groupOnlyA }
    },
    activeGroupIdByWorktree: {
      [FOLDER_KEY]: groupFolder,
      [TWIN_WT]: groupTwin,
      [ONLY_A_WT]: groupOnlyA
    },
    browserTabsByWorktree: {
      [FOLDER_KEY]: [browserAServer.workspace, browserAClient.workspace, browserB.workspace],
      [TWIN_WT]: [browserATwin.workspace, browserBTwin.workspace],
      [ONLY_A_WT]: [browserAOnly.workspace]
    },
    browserPagesByWorkspace: {
      'bws-a-server': [browserAServer.page],
      'bws-a-client': [browserAClient.page],
      'bws-b-folder': [browserB.page],
      'bws-a-twin': [browserATwin.page],
      'bws-b-twin': [browserBTwin.page],
      'bws-a-only': [browserAOnly.page]
    },
    remoteBrowserPageHandlesByPageId: {
      'page-a-client': {
        environmentId: ENV_A,
        remotePageId: 'page-a-client',
        restoredFromSession: true,
        restoredClientHosted: true
      },
      'page-b-folder': { environmentId: ENV_B, remotePageId: 'page-b-folder' }
    },
    clientHostedBrowserCloseIntentsByEnvironment: {
      [ENV_A]: [{ browserPageId: 'page-a-client', worktreeId: FOLDER_KEY, closedAt: NOW }],
      [ENV_B]: [{ browserPageId: 'page-b-closed', worktreeId: FOLDER_KEY, closedAt: NOW }]
    },
    openFiles,
    agentStatusByPaneKey: acceptedAgentStatuses([
      [chatPaneKey('sess-a-folder'), makeAgentStatus(chatPaneKey('sess-a-folder'), 'working')],
      [chatPaneKey('sess-b-folder'), makeAgentStatus(chatPaneKey('sess-b-folder'), 'done')]
    ]),
    restoredRuntimeHostIdByWorkspaceSessionKey: {
      [FOLDER_KEY]: HOST_A,
      [TWIN_WT]: HOST_A
    },
    contestedPrimaryHostBySessionKey: {
      [FOLDER_KEY]: HOST_A,
      [TWIN_WT]: HOST_A
    },
    contestedHostWorkspaceSessions: {
      [HOST_A]: emptySession(),
      [HOST_B]: emptySession()
    },
    hydratedRuntimeSessionHostIds: [HOST_A, HOST_B],
    activeWorktreeId: FOLDER_KEY,
    activeWorkspaceKey: FOLDER_KEY,
    activeWorkspaceExecutionHostId: HOST_A,
    activeTabIdByWorktree: {
      [FOLDER_KEY]: 'term-a-folder',
      [TWIN_WT]: 'term-a-twin'
    },
    activeBrowserTabIdByWorktree: {
      [FOLDER_KEY]: 'bws-a-client',
      [TWIN_WT]: 'bws-a-twin'
    },
    activeTabTypeByWorktree: {
      [FOLDER_KEY]: 'agent-session',
      [TWIN_WT]: 'agent-session'
    },
    lastVisitedAtByWorktreeId: {
      [`${HOST_A}|${FOLDER_KEY}`]: NOW,
      [`${HOST_B}|${FOLDER_KEY}`]: NOW - 10,
      [`${HOST_A}|${TWIN_WT}`]: NOW,
      [`${HOST_B}|${TWIN_WT}`]: NOW - 10
    }
  })
}

describe('purgeStaleRuntimeHostState', () => {
  it('purges host A tabs, browser tabs, and worker workspaces across a shared folder without touching host B', () => {
    const store = createTestStore()
    seedTwinServerState(store)

    store.getState().purgeStaleRuntimeHostState([ENV_A])

    const after = store.getState()
    expect(after.folderWorkspaces.map((f) => [f.id, f.executionHostId])).toEqual([
      [FOLDER_ID, HOST_B]
    ])
    expect(after.worktreesByRepo['repo-shared']?.map((w) => [w.id, w.hostId])).toEqual([
      [TWIN_WT, HOST_B]
    ])
    expect(after.unifiedTabsByWorktree[FOLDER_KEY]?.map((t) => t.id)).toEqual([
      'term-b-folder',
      'chat-b-folder',
      'bws-tab-b-folder',
      'editor-b-edit'
    ])
    expect(after.tabsByWorktree[FOLDER_KEY]?.map((t) => t.id)).toEqual(['term-b-folder'])
    expect(after.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual(['bws-b-folder'])
    expect(after.browserPagesByWorkspace['bws-a-server']).toBeUndefined()
    expect(after.browserPagesByWorkspace['bws-a-client']).toBeUndefined()
    expect(after.browserPagesByWorkspace['bws-b-folder']?.map((p) => p.id)).toEqual([
      'page-b-folder'
    ])
    expect(after.remoteBrowserPageHandlesByPageId['page-a-client']).toBeUndefined()
    expect(after.remoteBrowserPageHandlesByPageId['page-b-folder']?.environmentId).toBe(ENV_B)
    expect(after.openFiles.map((f) => f.id)).toEqual(['file-b-edit', 'file-b-twin'])

    expect(after.unifiedTabsByWorktree[TWIN_WT]?.map((t) => t.id)).toEqual([
      'term-b-twin',
      'chat-b-twin',
      'bws-tab-b-twin',
      'editor-b-twin'
    ])
    expect(after.browserTabsByWorktree[TWIN_WT]?.map((b) => b.id)).toEqual(['bws-b-twin'])
    expect(after.browserPagesByWorkspace['bws-a-twin']).toBeUndefined()
    expect(after.activeTabIdByWorktree[TWIN_WT]).toBeUndefined()
    expect(after.groupsByWorktree[TWIN_WT]?.[0]?.activeTabId).toBe('term-b-twin')
    expect(after.activeBrowserTabIdByWorktree[TWIN_WT]).toBeUndefined()

    expect(after.unifiedTabsByWorktree[ONLY_A_WT]).toBeUndefined()
    expect(after.tabsByWorktree[ONLY_A_WT]).toBeUndefined()
    expect(after.browserTabsByWorktree[ONLY_A_WT]).toBeUndefined()
    expect(after.browserPagesByWorkspace['bws-a-only']).toBeUndefined()

    expect(after.agentStatusByPaneKey.get(chatPaneKey('sess-a-folder'))).toBeUndefined()
    expect(after.agentStatusByPaneKey.get(chatPaneKey('sess-b-folder'))).toBeDefined()
    expect(after.restoredRuntimeHostIdByWorkspaceSessionKey[FOLDER_KEY]).toBeUndefined()
    expect(after.contestedPrimaryHostBySessionKey[FOLDER_KEY]).toBeUndefined()
    expect(after.contestedHostWorkspaceSessions[HOST_A]).toBeUndefined()
    expect(after.contestedHostWorkspaceSessions[HOST_B]).toBeDefined()
    expect(after.hydratedRuntimeSessionHostIds).toEqual([HOST_B])
    expect(after.clientHostedBrowserCloseIntentsByEnvironment[ENV_A]).toBeUndefined()
    expect(after.clientHostedBrowserCloseIntentsByEnvironment[ENV_B]).toHaveLength(1)
    expect(after.activeWorkspaceExecutionHostId).toBe(HOST_B)
    expect(after.lastVisitedAtByWorktreeId[`${HOST_A}|${FOLDER_KEY}`]).toBeUndefined()
    expect(after.lastVisitedAtByWorktreeId[`${HOST_B}|${FOLDER_KEY}`]).toBe(NOW - 10)
  })

  it('purges everything of a removed host with no twin while leaving unrelated local state unchanged', () => {
    const store = createTestStore()
    const folderA = folderWorkspaceKey('folder-only-a')
    const folderLocal = folderWorkspaceKey('folder-local')
    const wtA = 'repo-a::/work/a'
    const wtLocal = 'repo-local::/work/local'
    const browserA = makeBrowser('bws-only-a', 'page-only-a', folderA, ENV_A)
    const browserLocal = makeBrowser('bws-local', 'page-local', folderLocal, null)

    seedStore(store, {
      repos: [makeRepo('repo-a', HOST_A), makeRepo('repo-local', 'local')],
      folderWorkspaces: [makeFolder('folder-only-a', HOST_A), makeFolder('folder-local', 'local')],
      worktreesByRepo: {
        'repo-a': [makeWorktree(wtA, 'repo-a', HOST_A)],
        'repo-local': [makeWorktree(wtLocal, 'repo-local', 'local')]
      },
      tabsByWorktree: {
        [folderA]: [makeRemoteTab('term-only-a', folderA, 'p1', ENV_A)],
        [folderLocal]: [
          makeTab({ id: 'term-local', worktreeId: folderLocal, ptyId: 'local-pty-1' })
        ]
      },
      unifiedTabsByWorktree: {
        [folderA]: makeUnifiedTabs(folderA, 'g-a', [
          ['term-only-a', 'terminal', 'term-only-a', HOST_A],
          ['bws-tab-only-a', 'browser', 'bws-only-a', HOST_A]
        ]),
        [folderLocal]: makeUnifiedTabs(folderLocal, 'g-local', [
          ['term-local', 'terminal', 'term-local', 'local'],
          ['bws-tab-local', 'browser', 'bws-local', 'local']
        ])
      },
      browserTabsByWorktree: {
        [folderA]: [browserA.workspace],
        [folderLocal]: [browserLocal.workspace]
      },
      browserPagesByWorkspace: {
        'bws-only-a': [browserA.page],
        'bws-local': [browserLocal.page]
      },
      openFiles: [
        makeOpenFile('file-only-a', wtA, 'edit', ENV_A),
        makeOpenFile('file-local', wtLocal, 'edit', null)
      ],
      expandedDirs: { [folderA]: new Set(['/a']), [folderLocal]: new Set(['/local']) },
      activeWorktreeId: folderA,
      activeWorkspaceKey: folderA,
      activeWorkspaceExecutionHostId: HOST_A
    })

    store.getState().purgeStaleRuntimeHostState([ENV_A])

    const after = store.getState()
    expect(after.folderWorkspaces.map((f) => f.id)).toEqual(['folder-local'])
    expect(after.repos.map((r) => r.id)).toEqual(['repo-local'])
    // repo-a left `repos` with its only host, so no empty row list stays behind for it.
    expect(after.worktreesByRepo['repo-a']).toBeUndefined()
    expect(after.worktreesByRepo['repo-local']?.map((w) => w.id)).toEqual([wtLocal])
    expect(after.tabsByWorktree[folderA]).toBeUndefined()
    expect(after.unifiedTabsByWorktree[folderA]).toBeUndefined()
    expect(after.browserTabsByWorktree[folderA]).toBeUndefined()
    expect(after.browserPagesByWorkspace['bws-only-a']).toBeUndefined()
    expect(after.expandedDirs[folderA]).toBeUndefined()
    expect(after.activeWorktreeId).toBeNull()
    expect(after.activeWorkspaceKey).toBeNull()
    expect(after.activeWorkspaceExecutionHostId).toBeNull()

    expect(after.tabsByWorktree[folderLocal]?.map((t) => t.id)).toEqual(['term-local'])
    expect(after.browserTabsByWorktree[folderLocal]?.map((b) => b.id)).toEqual(['bws-local'])
    expect(after.browserPagesByWorkspace['bws-local']?.map((p) => p.id)).toEqual(['page-local'])
    expect(after.openFiles.map((f) => f.id)).toEqual(['file-local'])
    expect(after.expandedDirs[folderLocal]).toEqual(new Set(['/local']))
  })

  it('preserves old-format saved state with no host stamp while purging removed-host stamped entries', () => {
    const store = createTestStore()
    const legacyFolderKey = folderWorkspaceKey('legacy-folder')
    const legacyBrowser = makeBrowser('bws-legacy', 'page-legacy', legacyFolderKey, undefined)
    const removedBrowser = makeBrowser('bws-removed', 'page-removed', legacyFolderKey, ENV_A)
    const floatingLegacyBrowser = makeBrowser(
      'bws-floating-legacy',
      'page-floating-legacy',
      FLOATING_TERMINAL_WORKTREE_ID,
      undefined
    )
    const floatingRemovedBrowser = makeBrowser(
      'bws-floating-removed',
      'page-floating-removed',
      FLOATING_TERMINAL_WORKTREE_ID,
      ENV_A
    )

    seedStore(store, {
      folderWorkspaces: [
        makeFolder('legacy-folder', undefined),
        makeFolder('legacy-folder', HOST_A)
      ],
      tabsByWorktree: {
        [legacyFolderKey]: [
          makeTab({ id: 'term-legacy', worktreeId: legacyFolderKey, ptyId: null }),
          makeRemoteTab('term-removed', legacyFolderKey, 'p9', ENV_A)
        ]
      },
      unifiedTabsByWorktree: {
        [legacyFolderKey]: makeUnifiedTabs(legacyFolderKey, 'g1', [
          ['term-legacy', 'terminal', 'term-legacy'],
          ['chat-legacy', 'agent-session', 'sess-legacy'],
          ['bws-tab-legacy', 'browser', 'bws-legacy'],
          ['file-tab-legacy', 'editor', 'file-legacy'],
          ['term-removed', 'terminal', 'term-removed', HOST_A],
          ['chat-removed', 'agent-session', 'sess-removed', HOST_A],
          ['bws-tab-removed', 'browser', 'bws-removed', HOST_A]
        ]),
        [FLOATING_TERMINAL_WORKTREE_ID]: makeUnifiedTabs(FLOATING_TERMINAL_WORKTREE_ID, 'g-float', [
          ['bws-tab-float-legacy', 'browser', 'bws-floating-legacy'],
          ['bws-tab-float-removed', 'browser', 'bws-floating-removed', HOST_A]
        ])
      },
      browserTabsByWorktree: {
        [legacyFolderKey]: [legacyBrowser.workspace, removedBrowser.workspace],
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          floatingLegacyBrowser.workspace,
          floatingRemovedBrowser.workspace
        ]
      },
      browserPagesByWorkspace: {
        'bws-legacy': [legacyBrowser.page],
        'bws-removed': [removedBrowser.page],
        'bws-floating-legacy': [floatingLegacyBrowser.page],
        'bws-floating-removed': [floatingRemovedBrowser.page]
      },
      openFiles: [
        makeOpenFile('file-legacy', legacyFolderKey, 'edit', undefined),
        makeOpenFile('file-removed', legacyFolderKey, 'edit', ENV_A)
      ]
    })

    store.getState().purgeStaleRuntimeHostState([ENV_A])

    const after = store.getState()
    expect(after.folderWorkspaces.map((f) => [f.id, f.executionHostId])).toEqual([
      ['legacy-folder', undefined]
    ])
    expect(after.tabsByWorktree[legacyFolderKey]?.map((t) => t.id)).toEqual(['term-legacy'])
    expect(after.unifiedTabsByWorktree[legacyFolderKey]?.map((t) => t.id)).toEqual([
      'term-legacy',
      'chat-legacy',
      'bws-tab-legacy',
      'file-tab-legacy'
    ])
    expect(after.browserTabsByWorktree[legacyFolderKey]?.map((b) => b.id)).toEqual(['bws-legacy'])
    expect(after.browserPagesByWorkspace['bws-legacy']?.map((p) => p.id)).toEqual(['page-legacy'])
    expect(after.browserPagesByWorkspace['bws-removed']).toBeUndefined()
    expect(after.openFiles.map((f) => f.id)).toEqual(['file-legacy'])
    expect(after.browserTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.map((b) => b.id)).toEqual([
      'bws-floating-legacy'
    ])
    expect(after.browserPagesByWorkspace['bws-floating-removed']).toBeUndefined()
  })

  it('persists clean state after removal so nothing from host A returns on restart hydration', async () => {
    const store = createTestStore()
    seedTwinServerState(store)

    // Remove host A in renderer and persist partitioned session snapshots.
    store.getState().purgeStaleRuntimeHostState([ENV_A])
    const postPurge = store.getState()
    const payload = buildWorkspaceSessionPayload(postPurge)
    const { snapshots } = buildWorkspaceSessionHostSnapshots(payload, postPurge)

    const diskPartitions = new Map<ExecutionHostId, WorkspaceSessionState>()
    for (const snapshot of snapshots) {
      // Main-owned layout strips local layout fields from window saves; main fills defaults on read.
      diskPartitions.set(snapshot.hostId ?? 'local', { ...emptySession(), ...snapshot.state })
    }
    expect(diskPartitions.has(HOST_A)).toBe(false)

    // Restart into a fresh store with only surviving host B catalogs and hydrate from disk.
    const restarted = createTestStore()
    seedStore(restarted, {
      repos: [makeRepo('repo-shared', HOST_B)],
      folderWorkspaces: [makeFolder(FOLDER_ID, HOST_B)],
      worktreesByRepo: {
        'repo-shared': [makeWorktree(TWIN_WT, 'repo-shared', HOST_B)]
      },
      detectedWorktreesByRepo: {
        'repo-shared': {
          repoId: 'repo-shared',
          authoritative: true,
          source: 'git',
          worktrees: [makeDetectedWorktree(TWIN_WT, 'repo-shared', HOST_B)]
        }
      }
    })

    const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
      {
        get: async (hostId) => diskPartitions.get(hostId ?? 'local') ?? emptySession(),
        listHostIds: async () => [...diskPartitions.keys()]
      },
      restarted.getState().repos,
      [HOST_B]
    )

    restarted.getState().hydrateWorkspaceSession(read.session, {
      runtimeHostIdByWorkspaceSessionKey: read.runtimeHostIdByWorkspaceSessionKey,
      contestedHostWorkspaceSessions: read.contestedHostWorkspaceSessions,
      contestedPrimaryHostBySessionKey: read.contestedPrimaryHostBySessionKey,
      hydratedRuntimeSessionHostIds: read.hydratedRuntimeSessionHostIds
    })
    restarted.getState().hydrateEditorSession(read.session)
    restarted.getState().hydrateBrowserSession(read.session)
    restarted.getState().hydrateTabsSession(read.session)

    const hydrated = restarted.getState()
    expect(hydrated.unifiedTabsByWorktree[FOLDER_KEY]?.map((t) => t.id)).toEqual([
      'term-b-folder',
      'chat-b-folder',
      'bws-tab-b-folder',
      'editor-b-edit'
    ])
    expect(hydrated.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual(['bws-b-folder'])
    expect(hydrated.browserPagesByWorkspace['bws-a-server']).toBeUndefined()
    expect(hydrated.browserPagesByWorkspace['bws-a-client']).toBeUndefined()
    expect(hydrated.browserTabsByWorktree[TWIN_WT]?.map((b) => b.id)).toEqual(['bws-b-twin'])
    expect(hydrated.browserTabsByWorktree[ONLY_A_WT]).toBeUndefined()
    expect(hydrated.openFiles.map((f) => [f.filePath, f.runtimeEnvironmentId])).toEqual([
      ['/repo/file-b-edit.md', ENV_B],
      ['/repo/file-b-twin.md', ENV_B]
    ])
    expect(hydrated.tabsByWorktree[ONLY_A_WT]).toBeUndefined()
    expect(hydrated.clientHostedBrowserCloseIntentsByEnvironment[ENV_A]).toBeUndefined()
  })

  it('keeps surviving ssh-stamped tabs on a shared SSH worktree when removing a paired server', () => {
    const sshHost: ExecutionHostId = 'ssh:box-1'
    const sshWt = 'repo-ssh::/srv/app'

    const runScenario = (survivorRow: Worktree) => {
      const store = createTestStore()
      seedStore(store, {
        repos: [
          makeRepo('repo-ssh', HOST_A),
          makeRepo('repo-ssh', survivorRow.runtimeOwnerEnvironmentId ? HOST_B : sshHost)
        ],
        worktreesByRepo: {
          'repo-ssh': [
            { ...makeWorktree(sshWt, 'repo-ssh', sshHost), runtimeOwnerEnvironmentId: ENV_A },
            survivorRow
          ]
        },
        unifiedTabsByWorktree: {
          [sshWt]: [
            makeUnifiedTab('chat-ssh-shared', sshWt, 'agent-session', 'sess-ssh', 'g-ssh', sshHost),
            makeUnifiedTab('chat-env-a', sshWt, 'agent-session', 'sess-a', 'g-ssh', HOST_A),
            makeUnifiedTab('chat-env-b', sshWt, 'agent-session', 'sess-b', 'g-ssh', HOST_B)
          ]
        },
        groupsByWorktree: {
          [sshWt]: [
            {
              id: 'g-ssh',
              worktreeId: sshWt,
              activeTabId: 'chat-ssh-shared',
              tabOrder: ['chat-ssh-shared', 'chat-env-a', 'chat-env-b']
            }
          ]
        },
        layoutByWorktree: { [sshWt]: { type: 'leaf', groupId: 'g-ssh' } },
        activeGroupIdByWorktree: { [sshWt]: 'g-ssh' }
      })

      store.getState().purgeStaleRuntimeHostState([ENV_A])
      return store.getState().unifiedTabsByWorktree[sshWt]?.map((t) => t.id)
    }

    // Surviving remote proxy sharing ssh:box-1 keeps ssh-stamped and host-B tabs.
    expect(
      runScenario({ ...makeWorktree(sshWt, 'repo-ssh', sshHost), runtimeOwnerEnvironmentId: ENV_B })
    ).toEqual(['chat-ssh-shared', 'chat-env-b'])

    // Surviving direct SSH row on this machine keeps ssh-stamped tabs.
    expect(runScenario(makeWorktree(sshWt, 'repo-ssh', sshHost))).toEqual([
      'chat-ssh-shared',
      'chat-env-b'
    ])
  })

  it('keeps surviving host folder state when its folder row is missing at removal time', () => {
    const runScenario = (withRestoredOwner: boolean) => {
      const store = createTestStore()
      const browserA = makeBrowser('bws-a-missing', 'page-a-missing', FOLDER_KEY, ENV_A)
      const browserB = makeBrowser('bws-b-missing', 'page-b-missing', FOLDER_KEY, ENV_B)

      seedStore(store, {
        // Only host A's folder row has arrived; surviving host B's folder row is missing.
        folderWorkspaces: [makeFolder(FOLDER_ID, HOST_A)],
        tabsByWorktree: { [FOLDER_KEY]: [makeRemoteTab('term-b-only', FOLDER_KEY, 'p1', ENV_B)] },
        unifiedTabsByWorktree: {
          [FOLDER_KEY]: makeUnifiedTabs(FOLDER_KEY, 'g-m', [
            ['chat-a-missing', 'agent-session', 'sess-a-m', HOST_A],
            ['bws-tab-a-missing', 'browser', 'bws-a-missing', HOST_A],
            ['term-b-only', 'terminal', 'term-b-only', HOST_B],
            ['chat-b-missing', 'agent-session', 'sess-b-m', HOST_B],
            ['bws-tab-b-missing', 'browser', 'bws-b-missing', HOST_B],
            ['editor-b-missing', 'editor', 'file-b-missing', HOST_B]
          ])
        },
        groupsByWorktree: {
          [FOLDER_KEY]: [
            {
              id: 'g-m',
              worktreeId: FOLDER_KEY,
              activeTabId: 'chat-b-missing',
              tabOrder: [
                'chat-a-missing',
                'bws-tab-a-missing',
                'term-b-only',
                'chat-b-missing',
                'bws-tab-b-missing',
                'editor-b-missing'
              ]
            }
          ]
        },
        layoutByWorktree: { [FOLDER_KEY]: { type: 'leaf', groupId: 'g-m' } },
        activeGroupIdByWorktree: { [FOLDER_KEY]: 'g-m' },
        browserTabsByWorktree: { [FOLDER_KEY]: [browserA.workspace, browserB.workspace] },
        browserPagesByWorkspace: {
          'bws-a-missing': [browserA.page],
          'bws-b-missing': [browserB.page]
        },
        openFiles: [makeOpenFile('file-b-missing', FOLDER_KEY, 'edit', ENV_B)],
        restoredRuntimeHostIdByWorkspaceSessionKey: withRestoredOwner
          ? { [FOLDER_KEY]: HOST_B }
          : {},
        activeWorktreeId: FOLDER_KEY,
        activeWorkspaceKey: FOLDER_KEY,
        activeWorkspaceExecutionHostId: HOST_B
      })

      store.getState().purgeStaleRuntimeHostState([ENV_A])
      return store.getState()
    }

    for (const withRestoredOwner of [true, false]) {
      const after = runScenario(withRestoredOwner)
      expect(after.folderWorkspaces).toEqual([])
      expect(after.tabsByWorktree[FOLDER_KEY]?.map((t) => t.id)).toEqual(['term-b-only'])
      expect(after.unifiedTabsByWorktree[FOLDER_KEY]?.map((t) => t.id)).toEqual([
        'term-b-only',
        'chat-b-missing',
        'bws-tab-b-missing',
        'editor-b-missing'
      ])
      expect(after.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual(['bws-b-missing'])
      expect(after.browserPagesByWorkspace['bws-a-missing']).toBeUndefined()
      expect(after.browserPagesByWorkspace['bws-b-missing']?.map((p) => p.id)).toEqual([
        'page-b-missing'
      ])
      expect(after.openFiles.map((f) => f.id)).toEqual(['file-b-missing'])
      expect(after.activeWorktreeId).toBe(FOLDER_KEY)
      expect(after.activeWorkspaceExecutionHostId).toBe(HOST_B)
      // The next save must keep the survivor's folder session in its own partition.
      const payload = buildWorkspaceSessionPayload(after)
      const { snapshots } = buildWorkspaceSessionHostSnapshots(payload, after)
      const owners = snapshots.filter((snap) => snap.state.tabsByWorktree?.[FOLDER_KEY]?.length)
      expect(owners.map((snap) => snap.hostId)).toEqual([HOST_B])
    }
  })
})
