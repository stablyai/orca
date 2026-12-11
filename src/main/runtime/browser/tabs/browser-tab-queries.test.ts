import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { BrowserError } from '../../../browser/browser-error'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { ServeBrowserTabs } from '../headless/serve-browser-tabs'
import { RuntimeBrowserTabCatalog } from './browser-tab-catalog'
import { RuntimeBrowserTabQueries } from './browser-tab-queries'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WT = 'repo-1::/work/one'
const PAGE_ID = 'page-a'

/** A windowless server: real saved tabs written by main's real layout commands, and its page registry. */
function server() {
  let session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  const registry = getRuntimeBrowserPageRegistry({})
  const serveBrowserTabs = new ServeBrowserTabs({
    backend: () => null,
    windowless: () => true,
    livePageIds: () => new Set(),
    savedWorktreeIds: () => [WT],
    session: () => session,
    hostId: () => LOCAL_EXECUTION_HOST_ID,
    save: (_worktreeId, next) => {
      session = next
    },
    applyLayout: async (command: LayoutCommand) => {
      const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
      const outcome = applyLayoutCommand(loaded.layout, command, {
        mintId: randomUUID,
        mintLeafId: randomUUID,
        now: Date.now
      })
      if (!outcome.ok) {
        return outcome
      }
      session = saveWorkspaceLayout({ ...loaded, layout: outcome.model })
      return { ok: true as const, result: outcome.result }
    }
  })
  const host = {
    getAgentBrowserBridge: () => null,
    resolveBrowserWorkspace: async () => ({ id: WT }),
    getRuntimeBrowserPageRegistry: () => registry,
    readBrowserTabBar: () => [],
    markHeadlessBrowserSessionTabActive: async () => {},
    notifyHeadlessBrowserSessionTabsChanged: () => {},
    notifyBrowserPageList: () => {},
    readBrowserPageAnnotations: () => [],
    serveBrowserTabs
  }
  // No guest runs here for a desktop-hosted page: the server's own lookup finds nothing.
  const notFound = async (): Promise<never> => {
    throw new BrowserError('browser_tab_not_found', `Browser page ${PAGE_ID} was not found`)
  }
  const targets = {
    requireAgentBrowserBridge: () => {
      throw new Error('no browser engine on this server')
    },
    resolveBrowserCommandTarget: notFound,
    resolveBrowserWorktreeId: notFound,
    notifyRendererBrowserPaneFocus: () => {},
    ensureBrowserPageActive: notFound
  }
  const catalog = new RuntimeBrowserTabCatalog(host, targets)
  return {
    serveBrowserTabs,
    registry,
    queries: new RuntimeBrowserTabQueries(host, targets, catalog)
  }
}

describe('showing a desktop-hosted page that is still starting', () => {
  it('waits for its desktop to start it and shows it, instead of looking for a guest here', async () => {
    const { serveBrowserTabs, registry, queries } = server()
    let publish = () => {}
    const opening = serveBrowserTabs.openThenStart(
      {
        worktreeId: WT,
        pageId: PAGE_ID,
        url: 'https://example.test/',
        title: '',
        clientHost: { browserHostClientId: 'host-a', pairedDeviceId: 'device-a', savedAt: 1 }
      },
      () =>
        new Promise((resolve) => {
          publish = () => {
            registry.publishClientPage({
              browserPageId: PAGE_ID,
              workspaceId: WT,
              browserProfileId: 'default',
              executionHostKey: 'execution-host',
              placement: {
                kind: 'client',
                browserHostClientId: 'host-a',
                browserHostGeneration: 1,
                pageHostGeneration: 1
              },
              pairedDeviceId: 'device-a',
              url: 'https://example.test/',
              loading: false,
              active: false
            })
            resolve({ browserPageId: PAGE_ID })
          }
        }),
      async () => {}
    )
    await vi.waitFor(() => expect(serveBrowserTabs.isStarting(PAGE_ID)).toBe(true))
    const shown = queries.browserTabShow({ page: PAGE_ID, worktree: `id:${WT}` })
    publish()
    await expect(shown).resolves.toMatchObject({
      tab: { browserPageId: PAGE_ID, url: 'https://example.test/', worktreeId: WT }
    })
    await opening
  })
})
