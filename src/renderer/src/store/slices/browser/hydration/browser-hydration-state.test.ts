import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import { projectHydratedBrowserSession } from './browser-hydration-state'

const WT = 'repo-1::/work/one'

function savedTab(id: string, clientHost?: { browserHostClientId: string; desktopOnly?: true }) {
  return {
    id,
    worktreeId: WT,
    url: 'https://example.test/',
    title: id,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...(clientHost ? { clientHost: { ...clientHost, savedAt: 1 } } : {})
  }
}

describe('restoring a session a server saved for its paired desktops', () => {
  it('drops the tabs those desktops host, so this window draws no blank tab for them', () => {
    const session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: {
        [WT]: [
          savedTab('own'),
          savedTab('hosted', { browserHostClientId: 'host-b' }),
          savedTab('desktop-only', { browserHostClientId: 'host-a', desktopOnly: true })
        ]
      }
    }
    const state = {
      activeWorktreeId: null,
      activeTabType: 'terminal' as const,
      activeTabTypeByWorktree: {},
      openFiles: [],
      tabsByWorktree: {}
    }
    const restored = projectHydratedBrowserSession(state, session, new Set([WT]), {
      skipsHostedTabs: true
    })
    expect(restored.browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual(['own'])
  })
})

describe('drawing this desktop’s own tab from a server frame', () => {
  const state = {
    activeWorktreeId: null,
    activeTabType: 'terminal' as const,
    activeTabTypeByWorktree: {},
    openFiles: [],
    tabsByWorktree: {}
  }

  function sessionWith(
    browserPagesByWorkspace?: WorkspaceSessionState['browserPagesByWorkspace']
  ): WorkspaceSessionState {
    return {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: {
        [WT]: [
          savedTab('server-tab'),
          savedTab('desktop-only', { browserHostClientId: 'host-a', desktopOnly: true })
        ]
      },
      ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {})
    }
  }

  it('keeps a desktop-only tab with no page record local, so it renders here and closes by layout', () => {
    const restored = projectHydratedBrowserSession(state, sessionWith(), new Set([WT]), {
      unchosenStaysUnset: true
    })
    const pages = restored.browserPagesByWorkspace['desktop-only']
    expect(pages).toHaveLength(1)
    expect(pages?.[0]?.browserRuntimeEnvironmentId).toBeNull()
    // A tab without a client host still inherits the workspace's host.
    expect(restored.browserPagesByWorkspace['server-tab']?.[0]).not.toHaveProperty(
      'browserRuntimeEnvironmentId'
    )
    // The server's shell names https://example.test/; the server never picks where this
    // desktop's webview goes, so the stand-in stays blank.
    expect(pages?.[0]?.url).toBe(ORCA_BROWSER_BLANK_URL)
    // Only the desktop-only stand-in is held back from replacing the page the overlay saved.
    expect(pages?.[0]?.shellFallbackUrl).toBe(ORCA_BROWSER_BLANK_URL)
    expect(restored.browserPagesByWorkspace['server-tab']?.[0]).not.toHaveProperty(
      'shellFallbackUrl'
    )
  })

  it('marks a desktop-only tab’s stored pages local when they arrive without an owner', () => {
    const restored = projectHydratedBrowserSession(
      state,
      sessionWith({
        'desktop-only': [
          {
            id: 'page-1',
            workspaceId: 'desktop-only',
            worktreeId: WT,
            url: 'https://example.test/',
            title: 'page',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ]
      }),
      new Set([WT]),
      { unchosenStaysUnset: true }
    )
    expect(
      restored.browserPagesByWorkspace['desktop-only']?.[0]?.browserRuntimeEnvironmentId
    ).toBeNull()
    // A saved page is a real one: nothing holds it back.
    expect(restored.browserPagesByWorkspace['desktop-only']?.[0]).not.toHaveProperty(
      'shellFallbackUrl'
    )
  })
})
