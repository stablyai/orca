import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { PersistedBrowserPage } from '../../../shared/workspace-session/workspace-session-state-types'
import { windowViewPatchForMain } from '../../persistence/window-save-view'
import { projectWindowSessionForRead } from './window-view-session-read-projection'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import { fenceWindowSessionPatch, fenceWindowSessionStateSave } from './window-view-save-fence'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('projectWindowSessionForRead', () => {
  it('projects session:get reads to only the requesting window’s owned workspaces and tabs', () => {
    const wsMain = 'repo-b::/main'
    const wsProject = 'repo-a::/proj'
    const owners = new Map([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsProject), 'win-project']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [wsMain]: [
          {
            id: 'tab-main',
            ptyId: 'pty-main',
            worktreeId: wsMain,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [wsProject]: [
          {
            id: 'tab-proj',
            ptyId: 'pty-proj',
            worktreeId: wsProject,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null },
        'tab-proj': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      openFilesByWorktree: {
        [wsMain]: [
          {
            filePath: '/main/README.md',
            relativePath: 'README.md',
            worktreeId: wsMain,
            language: 'markdown'
          }
        ],
        [wsProject]: [
          {
            filePath: '/proj/README.md',
            relativePath: 'README.md',
            worktreeId: wsProject,
            language: 'markdown'
          }
        ]
      }
    }

    const forMain = projectWindowSessionForRead(stored, null, MAIN_WINDOW_KEY, ownerOf, true)
    expect(Object.keys(forMain.tabsByWorktree)).toEqual([wsMain])
    expect(Object.keys(forMain.terminalLayoutsByTabId)).toEqual(['tab-main'])
    expect(Object.keys(forMain.openFilesByWorktree ?? {})).toEqual([wsMain])

    const forProject = projectWindowSessionForRead(stored, null, 'win-project', ownerOf, true)
    expect(Object.keys(forProject.tabsByWorktree)).toEqual([wsProject])
    expect(Object.keys(forProject.terminalLayoutsByTabId)).toEqual(['tab-proj'])
    expect(Object.keys(forProject.openFilesByWorktree ?? {})).toEqual([wsProject])
    expect(forProject.activeWorktreeId).toBeNull()
  })

  it('filters sleepingAgentSessionsByPaneKey, desktopRelayOwnerByTabId, and markdownFrontmatterVisible to owned workspaces', () => {
    const wsMain = 'repo-b::/main'
    const wsPopout = 'repo-a::/popout'
    const owners = new Map([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsPopout), 'win-popout']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [wsMain]: [
          {
            id: 'tab-main',
            ptyId: null,
            worktreeId: wsMain,
            title: 'Main',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [wsPopout]: [
          {
            id: 'tab-popout',
            ptyId: null,
            worktreeId: wsPopout,
            title: 'Popout',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null },
        'tab-popout': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      openFilesByWorktree: {
        [wsMain]: [
          {
            filePath: '/main/README.md',
            relativePath: 'README.md',
            worktreeId: wsMain,
            language: 'markdown'
          }
        ],
        [wsPopout]: [
          {
            filePath: '/popout/README.md',
            relativePath: 'README.md',
            worktreeId: wsPopout,
            language: 'markdown'
          }
        ]
      },
      sleepingAgentSessionsByPaneKey: {
        'pane-main': {
          paneKey: 'pane-main',
          worktreeId: wsMain,
          tabId: 'tab-main',
          agent: 'claude' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-main' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 1,
          updatedAt: 1
        },
        'pane-popout': {
          paneKey: 'pane-popout',
          worktreeId: wsPopout,
          tabId: 'tab-popout',
          agent: 'codex' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-popout' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 2,
          updatedAt: 2
        }
      },
      desktopRelayOwnerByTabId: {
        'tab-main': 'pty-main',
        'tab-popout': 'pty-popout'
      },
      markdownFrontmatterVisible: {
        '/main/README.md': true,
        '/popout/README.md': true
      },
      lastVisitedAtByWorktreeId: {
        [wsMain]: 100,
        [wsPopout]: 200
      }
    }

    const forPopout = projectWindowSessionForRead(stored, null, 'win-popout', ownerOf, true)
    expect(Object.keys(forPopout.sleepingAgentSessionsByPaneKey ?? {})).toEqual(['pane-popout'])
    expect(Object.keys(forPopout.desktopRelayOwnerByTabId ?? {})).toEqual(['tab-popout'])
    expect(Object.keys(forPopout.markdownFrontmatterVisible ?? {})).toEqual(['/popout/README.md'])
    expect(forPopout.lastVisitedAtByWorktreeId).toEqual(stored.lastVisitedAtByWorktreeId)

    const forMain = projectWindowSessionForRead(stored, null, MAIN_WINDOW_KEY, ownerOf, true)
    expect(Object.keys(forMain.sleepingAgentSessionsByPaneKey ?? {})).toEqual([
      'pane-main',
      'pane-popout'
    ])
    expect(Object.keys(forMain.desktopRelayOwnerByTabId ?? {})).toEqual(['tab-main'])
    expect(Object.keys(forMain.markdownFrontmatterVisible ?? {})).toEqual([
      '/main/README.md',
      '/popout/README.md'
    ])
  })

  it('preserves pop-out sleeping-agent records on a paired-server partition when main reads and saves', () => {
    const runtimeHost = toRuntimeExecutionHostId('env1')
    const wsMain = 'repo-b::/main'
    const wsPopout = 'repo-a::/popout'
    const owners = new Map([
      [workspaceIdentityOf(runtimeHost, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(runtimeHost, wsPopout), 'win-popout']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [wsMain]: [
          {
            id: 'tab-main',
            ptyId: null,
            worktreeId: wsMain,
            title: 'Main',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [wsPopout]: [
          {
            id: 'tab-popout',
            ptyId: null,
            worktreeId: wsPopout,
            title: 'Popout',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null },
        'tab-popout': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      sleepingAgentSessionsByPaneKey: {
        'pane-main': {
          paneKey: 'pane-main',
          worktreeId: wsMain,
          tabId: 'tab-main',
          agent: 'claude' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-main' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 1,
          updatedAt: 1
        },
        'pane-popout': {
          paneKey: 'pane-popout',
          worktreeId: wsPopout,
          tabId: 'tab-popout',
          agent: 'codex' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-popout' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 2,
          updatedAt: 2
        }
      }
    }

    // Main reads the paired-server partition, adds its own sleeping-agent record, and saves.
    const mainRead = projectWindowSessionForRead(
      stored,
      runtimeHost,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    const incomingPatch = {
      sleepingAgentSessionsByPaneKey: {
        ...mainRead.sleepingAgentSessionsByPaneKey,
        'pane-main-2': {
          paneKey: 'pane-main-2',
          worktreeId: wsMain,
          tabId: 'tab-main',
          agent: 'claude' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-main-2' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 3,
          updatedAt: 3
        }
      }
    }
    const { patch: fenced } = fenceWindowSessionPatch(
      stored,
      incomingPatch,
      runtimeHost,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    const { patch: savedPatch } = windowViewPatchForMain(stored, fenced, runtimeHost, undefined)
    const nextStored = { ...stored, ...savedPatch }
    expect(Object.keys(nextStored.sleepingAgentSessionsByPaneKey ?? {}).sort()).toEqual([
      'pane-main',
      'pane-main-2',
      'pane-popout'
    ])

    // A pop-out window's save on the same partition must also preserve main's records.
    const { patch: popoutFenced } = fenceWindowSessionPatch(
      nextStored,
      { sleepingAgentSessionsByPaneKey: {} },
      runtimeHost,
      'win-popout',
      ownerOf,
      true
    )
    const afterPopout = { ...nextStored, ...popoutFenced }
    expect(Object.keys(afterPopout.sleepingAgentSessionsByPaneKey ?? {}).sort()).toEqual([
      'pane-main',
      'pane-main-2',
      'pane-popout'
    ])
  })

  it('projects and fences browserPagesByWorkspace by owning worktree instead of treating browserWorkspaceId as a worktreeId', () => {
    const wsMain = 'repo-b::/main'
    const wsPopout = 'repo-a::/popout'
    const owners = new Map([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsPopout), 'win-popout']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const page = (
      id: string,
      workspaceId: string,
      worktreeId: string,
      url: string
    ): PersistedBrowserPage => ({
      id,
      workspaceId,
      worktreeId,
      url,
      title: url,
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1
    })

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: {
        [wsMain]: [
          {
            id: 'browser-ws-main',
            worktreeId: wsMain,
            url: 'http://127.0.0.1:3000/main',
            title: 'Main',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ],
        [wsPopout]: [
          {
            id: 'browser-ws-popout',
            worktreeId: wsPopout,
            url: 'http://127.0.0.1:3000/popout-1',
            title: 'Popout 1',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 2
          }
        ]
      },
      browserPagesByWorkspace: {
        'browser-ws-main': [
          page('page-main', 'browser-ws-main', wsMain, 'http://127.0.0.1:3000/main')
        ],
        'browser-ws-popout': [
          page('page-popout', 'browser-ws-popout', wsPopout, 'http://127.0.0.1:3000/popout-1')
        ]
      }
    }

    const forMain = projectWindowSessionForRead(stored, null, MAIN_WINDOW_KEY, ownerOf, true)
    expect(Object.keys(forMain.browserPagesByWorkspace ?? {})).toEqual(['browser-ws-main'])

    const forPopout = projectWindowSessionForRead(stored, null, 'win-popout', ownerOf, true)
    expect(Object.keys(forPopout.browserPagesByWorkspace ?? {})).toEqual(['browser-ws-popout'])

    // Secondary window updates its own browser page URL and creates a new browser workspace,
    // while attempting to overwrite main's browser workspace: only owned entries pass the fence.
    const navigatedPopoutPage = page(
      'page-popout',
      'browser-ws-popout',
      wsPopout,
      'http://127.0.0.1:3000/popout-2'
    )
    const createdPopoutPage = page(
      'page-new',
      'browser-ws-new',
      wsPopout,
      'http://127.0.0.1:3000/new'
    )
    const spoofedMainPage = page(
      'page-main',
      'browser-ws-main',
      wsPopout,
      'http://127.0.0.1:3000/hijack'
    )

    const { entriesPatch } = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: {},
        entries: {
          browserPagesByWorkspace: {
            set: {
              'browser-ws-popout': [navigatedPopoutPage],
              'browser-ws-new': [createdPopoutPage],
              'browser-ws-main': [spoofedMainPage]
            },
            remove: ['browser-ws-main']
          }
        }
      },
      null,
      'win-popout',
      ownerOf,
      true
    )
    expect(entriesPatch.entries.browserPagesByWorkspace).toEqual({
      set: {
        'browser-ws-popout': [navigatedPopoutPage],
        'browser-ws-new': [createdPopoutPage]
      },
      remove: []
    })

    const { state: fencedSave } = fenceWindowSessionStateSave(
      stored,
      {
        ...stored,
        browserPagesByWorkspace: {
          'browser-ws-main': [spoofedMainPage],
          'browser-ws-popout': [navigatedPopoutPage]
        }
      },
      null,
      'win-popout',
      ownerOf,
      true
    )
    expect(fencedSave.browserPagesByWorkspace?.['browser-ws-main']?.[0]?.url).toBe(
      'http://127.0.0.1:3000/main'
    )
    expect(fencedSave.browserPagesByWorkspace?.['browser-ws-popout']?.[0]?.url).toBe(
      'http://127.0.0.1:3000/popout-2'
    )
  })
})
