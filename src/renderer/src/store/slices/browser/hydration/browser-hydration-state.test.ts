import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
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

  it('keeps overlay-backed desktop-only tabs under skipsHostedTabs and stamps unset desktop-only page env to null', () => {
    const baseState = {
      activeWorktreeId: null,
      activeTabType: 'terminal' as const,
      activeTabTypeByWorktree: {},
      openFiles: [],
      tabsByWorktree: {}
    }
    const baseSession: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: {
        [WT]: [
          savedTab('own'),
          savedTab('hosted', { browserHostClientId: 'host-b' }),
          savedTab('desktop-only-unbacked', { browserHostClientId: 'host-a', desktopOnly: true }),
          savedTab('desktop-only-backed', { browserHostClientId: 'host-a', desktopOnly: true })
        ]
      },
      browserPagesByWorkspace: {
        'desktop-only-backed': [
          {
            ...savedTab('p-backed'),
            workspaceId: 'desktop-only-backed',
            url: 'about:blank',
            title: 'report.html',
            browserRuntimeEnvironmentId: null,
            docLocation: {
              kind: 'workspace-doc',
              worktreeId: WT,
              filePath: '/work/one/report.html'
            }
          }
        ]
      }
    }
    const skipped = projectHydratedBrowserSession(baseState, baseSession, new Set([WT]), {
      skipsHostedTabs: true
    })
    expect(skipped.browserTabsByWorktree[WT]?.map((tab) => tab.id)).toEqual([
      'own',
      'desktop-only-backed'
    ])
    expect(
      skipped.browserPagesByWorkspace['desktop-only-backed']?.[0]?.browserRuntimeEnvironmentId
    ).toBe(null)

    const hydrated = projectHydratedBrowserSession(baseState, baseSession, new Set([WT]))
    expect(
      hydrated.browserPagesByWorkspace['desktop-only-unbacked']?.[0]?.browserRuntimeEnvironmentId
    ).toBe(null)
    expect(
      hydrated.browserPagesByWorkspace['own']?.[0]?.browserRuntimeEnvironmentId
    ).toBeUndefined()
  })
})
