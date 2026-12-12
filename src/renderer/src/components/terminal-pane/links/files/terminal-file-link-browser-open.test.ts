import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { CreateBrowserTabOptions } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { openTerminalHtmlFileInBrowser } from './terminal-file-link-browser-open'

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn()
}))

const initialState = useAppStore.getState()

function makeBrowserWorkspace(worktreeId: string, url: string): BrowserWorkspace {
  const id = `browser-ws:${worktreeId}`
  const pageId = `page:${worktreeId}`
  return {
    id,
    worktreeId,
    url,
    title: 'report.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0,
    activePageId: pageId,
    pageIds: [pageId]
  }
}

function seedPairedWorkspaces(): {
  createBrowserTab: ReturnType<
    typeof vi.fn<
      (worktreeId: string, url: string, options?: CreateBrowserTabOptions) => BrowserWorkspace
    >
  >
} {
  const createBrowserTab = vi.fn<
    (worktreeId: string, url: string, options?: CreateBrowserTabOptions) => BrowserWorkspace
  >((worktreeId, url) => makeBrowserWorkspace(worktreeId, url))
  useAppStore.setState({
    ...initialState,
    repos: [
      {
        id: 'repo-b',
        path: '/srv/repo-b',
        displayName: 'repo-b',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: 'runtime:paired-studio'
      }
    ],
    worktreesByRepo: {
      'repo-b': [
        makeWorktree({
          id: 'wt-repo-b',
          repoId: 'repo-b',
          path: '/srv/repo-b',
          hostId: 'runtime:paired-studio',
          runtimeOwnerEnvironmentId: 'paired-studio'
        })
      ]
    },
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw-chat',
        name: 'Chat Workspace',
        folderPath: '/srv/bots/chat',
        executionHostId: 'runtime:paired-studio'
      })
    ],
    activeWorktreeId: 'folder:fw-chat',
    activeWorkspaceExecutionHostId: 'runtime:paired-studio',
    createBrowserTab
  })
  return { createBrowserTab }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  useAppStore.setState({
    repos: initialState.repos,
    worktreesByRepo: initialState.worktreesByRepo,
    folderWorkspaces: initialState.folderWorkspaces,
    activeWorktreeId: initialState.activeWorktreeId,
    activeWorkspaceExecutionHostId: initialState.activeWorkspaceExecutionHostId,
    groupsByWorktree: initialState.groupsByWorktree,
    activeGroupIdByWorktree: initialState.activeGroupIdByWorktree,
    unifiedTabsByWorktree: initialState.unifiedTabsByWorktree,
    browserTabsByWorktree: initialState.browserTabsByWorktree,
    browserPagesByWorkspace: initialState.browserPagesByWorkspace,
    createBrowserTab: initialState.createBrowserTab
  })
})

describe('openTerminalHtmlFileInBrowser cross-workspace placement', () => {
  it('places a remote doc-preview tab in placementWorkspaceId while keeping docLocation on the holding workspace', () => {
    const { createBrowserTab } = seedPairedWorkspaces()

    const opened = openTerminalHtmlFileInBrowser({
      filePath: '/srv/repo-b/report.html',
      worktreeId: 'wt-repo-b',
      placementWorkspaceId: 'folder:fw-chat',
      clientLocal: false,
      canOpenWithSystemDefault: false
    })

    expect(opened).toBe(true)
    expect(activateAndRevealWorkspace).toHaveBeenCalledWith('folder:fw-chat', {
      providesInitialSurface: true
    })
    expect(createBrowserTab).toHaveBeenCalledWith(
      'folder:fw-chat',
      expect.any(String),
      expect.objectContaining({
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: 'wt-repo-b',
          filePath: '/srv/repo-b/report.html'
        },
        browserRuntimeEnvironmentId: null
      })
    )
  })

  it('places a linked remote doc-preview in placementWorkspaceId without switching to the holding workspace', async () => {
    const { createBrowserTab } = seedPairedWorkspaces()
    createBrowserTab.mockImplementation((worktreeId, url, options) => {
      const workspace = makeBrowserWorkspace(worktreeId, url)
      const pageId = workspace.activePageId!
      const page: BrowserPage = {
        id: pageId,
        workspaceId: workspace.id,
        worktreeId,
        url,
        title: 'report.html',
        loading: false,
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: 0,
        browserRuntimeEnvironmentId: null,
        ...(options?.docLocation ? { docLocation: options.docLocation } : {})
      }
      useAppStore.setState((state) => ({
        browserTabsByWorktree: {
          ...state.browserTabsByWorktree,
          [worktreeId]: [workspace]
        },
        browserPagesByWorkspace: {
          ...state.browserPagesByWorkspace,
          [workspace.id]: [page]
        },
        unifiedTabsByWorktree: {
          ...state.unifiedTabsByWorktree,
          [worktreeId]: [
            ...(state.unifiedTabsByWorktree[worktreeId] ?? []),
            {
              id: 'tab-browser-1',
              entityId: workspace.id,
              contentType: 'browser',
              groupId: 'group-chat',
              worktreeId,
              executionHostId: 'runtime:paired-studio',
              label: 'report.html',
              customLabel: null,
              color: null,
              sortOrder: 1,
              createdAt: 0
            }
          ]
        }
      }))
      return workspace
    })
    useAppStore.setState({
      groupsByWorktree: {
        'folder:fw-chat': [
          {
            id: 'group-chat',
            worktreeId: 'folder:fw-chat',
            activeTabId: 'tab-chat',
            tabOrder: ['tab-chat']
          }
        ]
      },
      activeGroupIdByWorktree: { 'folder:fw-chat': 'group-chat' },
      unifiedTabsByWorktree: {
        'folder:fw-chat': [
          {
            id: 'tab-chat',
            entityId: 'session-1',
            contentType: 'terminal',
            groupId: 'group-chat',
            worktreeId: 'folder:fw-chat',
            executionHostId: 'runtime:paired-studio',
            label: 'Chat',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      }
    })

    const opened = openTerminalHtmlFileInBrowser({
      filePath: '/srv/repo-b/report.html',
      worktreeId: 'wt-repo-b',
      placementWorkspaceId: 'folder:fw-chat',
      fileExecutionHostId: 'runtime:paired-studio',
      clientLocal: false,
      canOpenWithSystemDefault: false,
      linkContext: {
        linkIntent: {
          workspaceId: 'folder:fw-chat',
          hostId: 'runtime:paired-studio',
          initialGroupId: 'group-chat',
          sourceTabId: 'tab-chat'
        },
        isCurrentRequest: () => true
      }
    })

    expect(opened).toBe(true)
    await vi.waitFor(() => {
      expect(activateAndRevealWorkspace).toHaveBeenCalledWith('folder:fw-chat', {
        providesInitialSurface: true,
        executionHostId: 'runtime:paired-studio'
      })
    })
    expect(createBrowserTab).toHaveBeenCalledWith(
      'folder:fw-chat',
      expect.any(String),
      expect.objectContaining({
        docLocation: {
          kind: 'workspace-doc',
          worktreeId: 'wt-repo-b',
          filePath: '/srv/repo-b/report.html'
        },
        executionHostId: 'runtime:paired-studio',
        browserRuntimeEnvironmentId: null
      })
    )
  })
})
