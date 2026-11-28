import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ServeBrowserTabs } from '../headless/serve-browser-tabs'
import { forgetPairedDeviceBrowserTabs } from './client-hosted-browser-tab-records'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WT = 'repo-1::/work/one'

/** A windowless server's saved partition, written through main's real layout commands. */
function windowlessServer() {
  let session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  const apply = async (command: LayoutCommand) => {
    const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
    const outcome = applyLayoutCommand(loaded.layout, command, {
      mintId: randomUUID,
      mintLeafId: randomUUID,
      now: Date.now
    })
    if (outcome.ok) {
      session = saveWorkspaceLayout({ ...loaded, layout: outcome.model })
      return { ok: true as const, result: outcome.result }
    }
    return outcome
  }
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
    applyLayout: (command) => apply(command)
  })
  const runtime = {
    serveBrowserTabs,
    retireRuntimeOwnedBrowserSessionTab: (worktreeId: string, pageId: string) =>
      serveBrowserTabs.closed(worktreeId, pageId)
  }
  const savedTabs = () =>
    (session.browserTabsByWorktree?.[WT] ?? []).map((tab) => ({
      id: tab.id,
      device: tab.clientHost?.pairedDeviceId
    }))
  return { runtime, serveBrowserTabs, apply, savedTabs }
}

describe('unpairing a desktop', () => {
  it("removes its client-hosted pages and its own tabs, and keeps another desktop's", async () => {
    const server = windowlessServer()
    const registry = getRuntimeBrowserPageRegistry(server.runtime)
    // Client-hosted pages, written before their desktop starts them.
    for (const [pageId, device] of [
      ['page-a', 'device-a'],
      ['page-b', 'device-b']
    ] as const) {
      await server.serveBrowserTabs.openThenStart(
        {
          worktreeId: WT,
          pageId,
          url: 'https://example.test/',
          title: '',
          clientHost: { browserHostClientId: `host-${device}`, pairedDeviceId: device, savedAt: 1 }
        },
        async () => {
          registry.publishClientPage({
            browserPageId: pageId,
            workspaceId: WT,
            browserProfileId: 'default',
            executionHostKey: 'execution-host',
            placement: {
              kind: 'client',
              browserHostClientId: `host-${device}`,
              browserHostGeneration: 1,
              pageHostGeneration: 1
            },
            pairedDeviceId: device,
            url: 'https://example.test/',
            loading: false,
            active: false
          })
          return { browserPageId: pageId }
        },
        async () => {}
      )
    }
    // Desktop A's own tab, which the server never opened.
    await server.apply({
      type: 'openBrowserTab',
      workspace: WT,
      tabId: 'own-tab-a',
      browserTabId: 'own-tab-a',
      pageId: 'own-page-a',
      clientHost: {
        browserHostClientId: 'host-device-a',
        pairedDeviceId: 'device-a',
        desktopOnly: true,
        savedAt: 1
      }
    })
    expect(server.savedTabs()).toEqual([
      { id: 'page-a', device: 'device-a' },
      { id: 'page-b', device: 'device-b' },
      { id: 'own-tab-a', device: 'device-a' }
    ])

    forgetPairedDeviceBrowserTabs(server.runtime, 'device-a')
    await vi.waitFor(() =>
      expect(server.savedTabs()).toEqual([{ id: 'page-b', device: 'device-b' }])
    )
    expect(registry.listPages().map((page) => page.browserPageId)).toEqual(['page-b'])
  })
})
