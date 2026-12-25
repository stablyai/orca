// A windowless server's tab records for pages paired desktops run: an unpaired desktop's, and ones no
// desktop came back for, are removed, and stay removed after a restart.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_HOSTED_BROWSER_PAGE_MAX_AGE_MS } from '../../../../shared/workspace-session/client-hosted-browser-page-record'
import {
  DESKTOP_TAB_KEPT_AT,
  type BrowserTabClientHost
} from '../../../../shared/browser/client-hosting/browser-tab-client-host'
import type { Store } from '../../../persistence/loading-store/store'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID as WT,
  openTopologyStore,
  reopenTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { dropUnhostedClientBrowserTabs } from './client-hosted-browser-tab-records'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'
import { openClientPageTabFirst } from './browser-client-page-tab-record'
import { getBrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry-instance'
import { setRuntimeBrowserCommandsFactory } from '../installation/runtime-browser-commands-factory'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => ({ hosts: [] }),
  sshConfigHostsToTargets: () => []
}))

const directories: string[] = []

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await closeTrackedTopologyStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function openServer() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-client-hosted-tabs-'))
  directories.push(directory)
  const store = await openTopologyStore(directory, emptyTerminalSessionProfile())
  return { directory, store, runtime: new OrcaRuntimeService(store) }
}

/** The saved browser tabs, as the store would load them, with the pairing each was recorded by. */
function savedTabs(store: Store) {
  return (store.getWorkspaceSession().browserTabsByWorktree?.[WT] ?? []).map((tab) => ({
    id: tab.id,
    device: tab.clientHost?.pairedDeviceId ?? null
  }))
}

/** A desktop's own tab, opened (or re-adopted) as a paired desktop's layout.apply carries it. */
async function openOwnTab(store: Store, tabId: string, clientHost: BrowserTabClientHost) {
  const outcome = await store.applyLayoutCommand!({
    type: 'openBrowserTab',
    workspace: WT,
    tabId,
    browserTabId: tabId,
    pageId: `${tabId}-page`,
    clientHost: { ...clientHost, desktopOnly: true }
  })
  expect(outcome.ok).toBe(true)
}

/** A page a desktop runs for the server, written before it starts as the server writes it. */
async function openClientPage(runtime: OrcaRuntimeService, pageId: string, device: string) {
  await runtime.serveBrowserTabs.openThenStart(
    {
      worktreeId: WT,
      pageId,
      url: 'https://example.test/',
      title: '',
      clientHost: { browserHostClientId: `host-${device}`, pairedDeviceId: device, savedAt: 1 }
    },
    async () => {
      getRuntimeBrowserPageRegistry(runtime).publishClientPage({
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

describe('unpairing a desktop', () => {
  it('removes its pages and its own tabs, re-adopted under a new pairing too, and keeps the other desktop’s', async () => {
    const { directory, store, runtime } = await openServer()
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-client-hosted-tabs-rpc-'))
    directories.push(userDataPath)
    const rpc = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await rpc.start()
    try {
      const pair = (name: string) => {
        const made = rpc.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name })
        if (!made.available) {
          throw new Error('WebSocket pairing unavailable')
        }
        // Seen, as a scanned link is: an unscanned one is handed out again.
        rpc.getDeviceRegistry()!.updateLastSeen(made.deviceId)
        return made.deviceId
      }
      const [firstA, b] = [pair('Desktop A'), pair('Desktop B')]
      await openOwnTab(store, 'own-a', {
        browserHostClientId: 'host-a',
        pairedDeviceId: firstA,
        savedAt: 1
      })
      await openOwnTab(store, 'own-b', {
        browserHostClientId: 'host-b',
        pairedDeviceId: b,
        savedAt: 1
      })
      // Desktop A pairs again: its re-adoption carries the new pairing.
      const a = pair('Desktop A again')
      await openOwnTab(store, 'own-a', {
        browserHostClientId: 'host-a',
        pairedDeviceId: a,
        savedAt: 2
      })
      await openClientPage(runtime, 'page-a', a)
      await openClientPage(runtime, 'page-b', b)
      expect(savedTabs(store)).toEqual([
        { id: 'own-a', device: a },
        { id: 'own-b', device: b },
        { id: 'page-a', device: a },
        { id: 'page-b', device: b }
      ])

      expect(rpc.revokeRuntimeAccess(a)).toBe(true)
      const kept = [
        { id: 'own-b', device: b },
        { id: 'page-b', device: b }
      ]
      await vi.waitFor(() => expect(savedTabs(store)).toEqual(kept))
      await runtime.serveBrowserTabs.closesSettled()
      expect(
        getRuntimeBrowserPageRegistry(runtime)
          .everyPage()
          .map((page) => page.browserPageId)
      ).toEqual(['page-b'])
      expect(savedTabs(await reopenTopologyStore(store, directory))).toEqual(kept)
    } finally {
      await rpc.stop()
    }
  })

  it('leaves no tabs behind when opens are already queued during unpair, while paired opens still land', async () => {
    const { directory, store, runtime } = await openServer()
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-client-hosted-tabs-rpc-'))
    directories.push(userDataPath)
    const rpc = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await rpc.start()
    try {
      const pair = (name: string) => {
        const made = rpc.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name })
        if (!made.available) {
          throw new Error('WebSocket pairing unavailable')
        }
        rpc.getDeviceRegistry()!.updateLastSeen(made.deviceId)
        return made.deviceId
      }
      const [a, b] = [pair('Desktop A'), pair('Desktop B')]
      const queued = [
        openOwnTab(store, 'queued-a-1', {
          browserHostClientId: 'host-a',
          pairedDeviceId: a,
          savedAt: DESKTOP_TAB_KEPT_AT
        }),
        store.applyLayoutCommand!({
          type: 'openBrowserPage',
          workspace: WT,
          browserTabId: 'queued-a-1',
          pageId: 'queued-a-1-page-2'
        }),
        openOwnTab(store, 'queued-a-2', {
          browserHostClientId: 'host-a',
          pairedDeviceId: a,
          savedAt: DESKTOP_TAB_KEPT_AT
        }),
        openOwnTab(store, 'queued-b-1', {
          browserHostClientId: 'host-b',
          pairedDeviceId: b,
          savedAt: DESKTOP_TAB_KEPT_AT
        })
      ]
      // None of the queued opens have committed yet when unpair runs.
      expect(savedTabs(store)).toEqual([])
      expect(rpc.revokeRuntimeAccess(a)).toBe(true)

      await Promise.all(queued)
      await runtime.serveBrowserTabs.closesSettled()
      expect(savedTabs(store)).toEqual([{ id: 'queued-b-1', device: b }])

      await openOwnTab(store, 'after-b-2', {
        browserHostClientId: 'host-b',
        pairedDeviceId: b,
        savedAt: DESKTOP_TAB_KEPT_AT
      })
      const kept = [
        { id: 'queued-b-1', device: b },
        { id: 'after-b-2', device: b }
      ]
      expect(savedTabs(store)).toEqual(kept)
      expect(savedTabs(await reopenTopologyStore(store, directory))).toEqual(kept)
    } finally {
      await rpc.stop()
    }
  })
})

describe('a desktop-hosted page whose tab closes while it starts', () => {
  it('is retired once its desktop publishes it, so no page outlives its tab', async () => {
    const { store, runtime } = await openServer()
    const registry = getRuntimeBrowserPageRegistry(runtime)
    const host = {
      serveBrowserTabs: runtime.serveBrowserTabs,
      getRuntimeBrowserPageRegistry: () => registry,
      getBrowserHostLeaseRegistry: () => getBrowserHostLeaseRegistry(runtime),
      retireRuntimeOwnedBrowserSessionTab: (worktreeId: string, pageId: string) =>
        runtime.retireRuntimeOwnedBrowserSessionTab(worktreeId, pageId),
      notifyHeadlessBrowserSessionTabsChanged: () => {},
      notifyBrowserPageList: () => {},
      resolveBrowserWorkspace: async () => {
        throw new Error('not resolved here')
      }
    }
    const opening = openClientPageTabFirst(
      host,
      {
        url: 'about:blank',
        page: 'page-a',
        placement: { kind: 'client', browserHostClientId: 'host-a' }
      },
      {
        worktree: { id: WT },
        caller: { pairedDeviceId: 'device-a' }
      },
      async (pageId) => {
        // The tab closes (a user, or an unpair) before its desktop answers with the page.
        runtime.serveBrowserTabs.closed(WT, pageId)
        registry.publishClientPage({
          browserPageId: pageId,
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
          url: 'about:blank',
          loading: false,
          active: false
        })
        return { browserPageId: pageId }
      }
    )
    await expect(opening).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    await runtime.serveBrowserTabs.closesSettled()
    expect(registry.everyPage()).toEqual([])
    expect(savedTabs(store)).toEqual([])
  })
})

describe('the startup sweep', () => {
  it('drops unbacked hosted pages, keeps old desktop-only tabs with the lasting stamp, and does nothing on the next start', async () => {
    const { directory, store, runtime } = await openServer()
    const now = 1_800_000_000_000
    await openOwnTab(store, 'own-fresh', {
      browserHostClientId: 'host-a',
      pairedDeviceId: 'a',
      savedAt: now
    })
    await openOwnTab(store, 'own-stale', {
      browserHostClientId: 'host-b',
      pairedDeviceId: 'b',
      savedAt: now - CLIENT_HOSTED_BROWSER_PAGE_MAX_AGE_MS - 1
    })
    await openClientPage(runtime, 'page-a', 'a')
    // Restarted: no desktop has published its page again yet, and none ever will for this one.
    const restarted = await reopenTopologyStore(store, directory)
    const runtimeAfter = new OrcaRuntimeService(restarted)

    dropUnhostedClientBrowserTabs(runtimeAfter)
    await runtimeAfter.serveBrowserTabs.closesSettled()

    const kept = [
      { id: 'own-fresh', device: 'a' },
      { id: 'own-stale', device: 'b' }
    ]
    const savedStamps = (s: Store) =>
      (s.getWorkspaceSession().browserTabsByWorktree?.[WT] ?? []).map((tab) => ({
        id: tab.id,
        savedAt: tab.clientHost?.savedAt ?? null
      }))
    expect(savedTabs(restarted)).toEqual(kept)
    expect(savedStamps(restarted)).toEqual([
      { id: 'own-fresh', savedAt: DESKTOP_TAB_KEPT_AT },
      { id: 'own-stale', savedAt: DESKTOP_TAB_KEPT_AT }
    ])

    const reloaded = await reopenTopologyStore(restarted, directory)
    expect(savedTabs(reloaded)).toEqual(kept)
    expect(savedStamps(reloaded)).toEqual([
      { id: 'own-fresh', savedAt: DESKTOP_TAB_KEPT_AT },
      { id: 'own-stale', savedAt: DESKTOP_TAB_KEPT_AT }
    ])

    const applySpy = vi.spyOn(reloaded, 'applyLayoutCommand')
    const runtimeSecond = new OrcaRuntimeService(reloaded)
    dropUnhostedClientBrowserTabs(runtimeSecond)
    await runtimeSecond.serveBrowserTabs.closesSettled()
    expect(applySpy).not.toHaveBeenCalled()
  })
})

describe('closing persisted browser tabs when no browser backend is configured', () => {
  it('retires desktopOnly and headless browser tabs via browserTabClose and closeMobileSessionTab across restart', async () => {
    setRuntimeBrowserCommandsFactory(null)
    const { directory, store, runtime } = await openServer()
    await openOwnTab(store, 'own-no-wt', {
      browserHostClientId: 'host-a',
      pairedDeviceId: 'a',
      savedAt: 1
    })
    await openOwnTab(store, 'own-with-wt', {
      browserHostClientId: 'host-a',
      pairedDeviceId: 'a',
      savedAt: 2
    })
    expect(
      (
        await store.applyLayoutCommand!({
          type: 'openBrowserTab',
          workspace: WT,
          tabId: 'tab-server-pinned',
          browserTabId: 'br-server-pinned',
          pageId: 'page-server-pinned'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await store.applyLayoutCommand!({
          type: 'setTabProps',
          workspace: WT,
          tabId: 'tab-server-pinned',
          isPinned: true
        })
      ).ok
    ).toBe(true)

    await expect(runtime.browserTabClose({ page: 'own-no-wt-page' })).resolves.toEqual({
      closed: true
    })
    await expect(
      runtime.browserTabClose({ worktree: `id:${WT}`, page: 'own-with-wt-page' })
    ).resolves.toEqual({
      closed: true
    })
    await runtime.serveBrowserTabs.closesSettled()

    // Non-user cleanup echoes must not delete a persisted headless browser tab.
    await expect(
      runtime.closeMobileSessionTab(`id:${WT}`, 'tab-server-pinned', {
        person: 'owner',
        reason: 'cleanup',
        force: true
      })
    ).resolves.toMatchObject({ refused: true })
    expect(savedTabs(store)).toEqual([{ id: 'br-server-pinned', device: null }])

    // session.tabs.close enforces pin guard unless forced, then retires the persisted headless tab.
    await expect(
      runtime.closeMobileSessionTab(`id:${WT}`, 'tab-server-pinned', {
        person: 'owner',
        reason: 'user'
      })
    ).rejects.toThrow('tab_pinned')
    const closedPinned = await runtime.closeMobileSessionTab(`id:${WT}`, 'tab-server-pinned', {
      person: 'owner',
      reason: 'user',
      force: true
    })
    expect(closedPinned).toMatchObject({ closed: true, retirementConfirmed: true })

    // Closing page 1 of a server-opened multi-page tab keeps page 2 intact without double-closing.
    await store.applyLayoutCommand!({
      type: 'openBrowserTab',
      workspace: WT,
      tabId: 'mp-1',
      browserTabId: 'mp-1',
      pageId: 'mp-1'
    })
    await store.applyLayoutCommand!({
      type: 'openBrowserPage',
      workspace: WT,
      browserTabId: 'mp-1',
      pageId: 'mp-2'
    })
    await runtime.closeMobileSessionTab(`id:${WT}`, 'mp-2', { person: 'owner', reason: 'user' })
    expect(store.getWorkspaceSession().browserTabsByWorktree?.[WT]?.map((t) => t.pageIds)).toEqual([
      ['mp-1']
    ])
    await runtime.closeMobileSessionTab(`id:${WT}`, 'mp-1', { person: 'owner', reason: 'user' })

    expect(savedTabs(store)).toEqual([])
    const restarted = await reopenTopologyStore(store, directory)
    expect(savedTabs(restarted)).toEqual([])
    expect(restarted.getWorkspaceSession().unifiedTabs?.[WT] ?? []).toEqual([])
  })
})
