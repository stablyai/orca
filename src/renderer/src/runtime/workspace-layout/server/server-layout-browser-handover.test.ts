// Desktop-only browser tab handover through the real server layout stream and fake server main.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_TAB_KEPT_AT,
  type BrowserTabClientHost
} from '../../../../../shared/browser/client-hosting/browser-tab-client-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetMirroredTerminalTabsForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { createFakeServerMain } from './testing/server-layout-editor-handover.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  HOST_GROUP,
  LEAF_ID,
  NOW,
  runtimeEnvironment,
  runtimeStatusEntry,
  serverLayout,
  serverTerminalTab,
  settle,
  WT
} from './testing/server-layout-frames.test-fixture'
import type { AppState } from '@/store/types'

const OWN_HOST = 'desktop-host-a'
const OWN_DEVICE = 'device-a'

type Mocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  server: ReturnType<typeof createFakeServerMain> | null
  inFlight: number
  maxInFlight: number
}

const mocks = vi.hoisted((): Mocks => ({
  streams: null,
  owners: new Map(),
  server: null,
  inFlight: 0,
  maxInFlight: 0
}))

vi.mock('../../browser/client-hosting/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => OWN_HOST
}))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async () => {}
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { kind: string },
    method: string,
    params: { command: LayoutCommand }
  ) => {
    if (method !== 'layout.apply' || target.kind !== 'environment') {
      return { ok: true }
    }
    mocks.inFlight += 1
    mocks.maxInFlight = Math.max(mocks.maxInFlight, mocks.inFlight)
    try {
      return await mocks.server!.reply(params.command)
    } finally {
      mocks.inFlight -= 1
    }
  }
}))

function desktopBrowserTabState(ids: readonly string[]): Partial<AppState> {
  const unifiedTabs = ids.map((id, i) => ({
    id,
    entityId: id,
    worktreeId: WT,
    contentType: 'browser' as const,
    groupId: HOST_GROUP,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: i,
    createdAt: NOW + i
  }))
  const browserTabs = ids.map((id, i) => ({
    id,
    worktreeId: WT,
    url: `https://example.test/${id}`,
    title: id,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW + i,
    pageIds: [`page-${id}`]
  }))
  const browserPagesByWorkspace = Object.fromEntries(
    ids.map((id, i) => [
      id,
      [
        {
          id: `page-${id}`,
          workspaceId: id,
          worktreeId: WT,
          url: `https://example.test/${id}`,
          title: id,
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: NOW + i,
          browserRuntimeEnvironmentId: null
        }
      ]
    ])
  )
  return {
    unifiedTabsByWorktree: { [WT]: unifiedTabs },
    groupsByWorktree: {
      [WT]: [{ id: HOST_GROUP, worktreeId: WT, tabOrder: [...ids], activeTabId: ids[0] ?? null }]
    },
    browserTabsByWorktree: { [WT]: browserTabs },
    browserPagesByWorkspace
  }
}

function serverLayoutWithBrowserTabs(
  tabs: readonly { id: string; clientHost: BrowserTabClientHost }[]
): PublishedWorkspaceLayout {
  const base = serverLayout([
    serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'),
    ...tabs.map(({ id }): PublishedTab => ({
      id,
      kind: 'browser',
      entityId: id,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }))
  ])
  return {
    ...base,
    browserTabs: tabs.map(({ id, clientHost }) => ({
      id,
      createdAt: NOW,
      pageIds: [`page-${id}`],
      clientHost
    }))
  }
}

const harness = createServerHarness(mocks)

function configurePairedServer(
  store: ReturnType<typeof harness.mirroredStore>,
  pairedDeviceId: string | undefined
) {
  const status = runtimeStatusEntry(CAPABLE.runtimeId, true)
  store.setState({
    runtimeEnvironments: [
      {
        ...runtimeEnvironment(ENV, CAPABLE.runtimeId, 1),
        ...(pairedDeviceId ? { pairedDeviceId } : {})
      }
    ],
    runtimeStatusByEnvironmentId: new Map([
      [
        ENV,
        {
          ...status,
          status: status.status
            ? { ...status.status, ...(pairedDeviceId ? { pairedDeviceId } : {}) }
            : null
        }
      ]
    ])
  })
}

beforeEach(() => {
  vi.stubGlobal('window', { api: {} })
  mocks.streams = createFakeLayoutStreams()
  mocks.owners.clear()
  mocks.inFlight = 0
  mocks.maxInFlight = 0
  setFrameDrawnServerWorkspaces(ENV, new Set())
  setPureClientServerEnvironment(ENV, null)
  resetMirroredTerminalTabsForTests()
})

afterEach(() => {
  harness.uninstallAll()
  setFrameDrawnServerWorkspaces(ENV, new Set())
  setPureClientServerEnvironment(ENV, null)
  resetMirroredTerminalTabsForTests()
  vi.unstubAllGlobals()
})

describe('desktop-only browser tab handover', () => {
  it('skips held tabs with the lasting stamp and matching device id, drawing the workspace at once', async () => {
    const store = harness.mirroredStore()
    store.setState(desktopBrowserTabState(['br-1']))
    configurePairedServer(store, OWN_DEVICE)
    mocks.server = createFakeServerMain(mocks.streams!, {
      [WT]: serverLayoutWithBrowserTabs([
        {
          id: 'br-1',
          clientHost: {
            browserHostClientId: OWN_HOST,
            pairedDeviceId: OWN_DEVICE,
            desktopOnly: true,
            savedAt: DESKTOP_TAB_KEPT_AT
          }
        }
      ])
    })
    mocks.server.answer = 'pending'
    harness.install(store)
    mocks.server.connect(mocks.streams!.openTo(ENV))
    await settle()

    expect(mocks.server.sent).toEqual([])
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true)
  })

  it.each([
    ['an ordinary timestamp', NOW, OWN_DEVICE, OWN_DEVICE],
    ['another device id', DESKTOP_TAB_KEPT_AT, 'old-device', OWN_DEVICE],
    ['an unknown own device id', DESKTOP_TAB_KEPT_AT, OWN_DEVICE, undefined]
  ])(
    'sends openBrowserTab as today when the server record has %s',
    async (_label, savedAt, serverDevice, ownDevice) => {
      const store = harness.mirroredStore()
      store.setState(desktopBrowserTabState(['br-1']))
      configurePairedServer(store, ownDevice)
      mocks.server = createFakeServerMain(mocks.streams!, {
        [WT]: serverLayoutWithBrowserTabs([
          {
            id: 'br-1',
            clientHost: {
              browserHostClientId: OWN_HOST,
              pairedDeviceId: serverDevice,
              desktopOnly: true,
              savedAt
            }
          }
        ])
      })
      harness.install(store)
      mocks.server.connect(mocks.streams!.openTo(ENV))
      await vi.waitFor(() => expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true))

      expect(mocks.server.sent).toEqual([
        expect.objectContaining({ type: 'openBrowserTab', tabId: 'br-1', browserTabId: 'br-1' })
      ])
    }
  )

  it('closes a skipped held tab on the server if it closes before the workspace draws', async () => {
    const store = harness.mirroredStore()
    store.setState(desktopBrowserTabState(['br-held', 'br-new']))
    configurePairedServer(store, OWN_DEVICE)
    mocks.server = createFakeServerMain(mocks.streams!, {
      [WT]: serverLayoutWithBrowserTabs([
        {
          id: 'br-held',
          clientHost: {
            browserHostClientId: OWN_HOST,
            pairedDeviceId: OWN_DEVICE,
            desktopOnly: true,
            savedAt: DESKTOP_TAB_KEPT_AT
          }
        }
      ])
    })
    mocks.server.answer = 'pending'
    harness.install(store)
    mocks.server.connect(mocks.streams!.openTo(ENV))
    await vi.waitFor(() => expect(mocks.server!.sent).toHaveLength(1))

    expect(mocks.server.sent[0]).toMatchObject({ type: 'openBrowserTab', tabId: 'br-new' })
    expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(false)

    // User closes the held tab while the workspace is still waiting for br-new.
    store.setState({
      unifiedTabsByWorktree: {
        [WT]: (store.getState().unifiedTabsByWorktree[WT] ?? []).filter((t) => t.id !== 'br-held')
      }
    })
    mocks.server.release(1)
    await vi.waitFor(() =>
      expect(mocks.server!.sent).toContainEqual(
        expect.objectContaining({ type: 'closeTabs', tabIds: ['br-held'] })
      )
    )
    mocks.server.release(1)
    await vi.waitFor(() => expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true))

    const serverTabIds = mocks.server.layout(WT)!.tabs.map((t) => t.id)
    expect(serverTabIds).not.toContain('br-held')
    expect(serverTabIds).toContain('br-new')
  })

  it('caps 300 missing tabs to 4 in flight at once, delivers all in order, and drops waiting ones on close', async () => {
    const ids = Array.from({ length: 300 }, (_, i) => `br-${String(i).padStart(3, '0')}`)
    const store = harness.mirroredStore()
    store.setState(desktopBrowserTabState(ids))
    configurePairedServer(store, OWN_DEVICE)
    mocks.server = createFakeServerMain(mocks.streams!, {
      [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
    })
    mocks.server.answer = 'pending'
    harness.install(store)
    mocks.server.connect(mocks.streams!.openTo(ENV))

    await vi.waitFor(() => expect(mocks.server!.sent).toHaveLength(4))
    expect(mocks.inFlight).toBe(4)

    for (let done = 0; done < ids.length;) {
      const batch = Math.min(4, ids.length - done)
      mocks.server.release(batch)
      done += batch
      const expectedSent = Math.min(done + 4, ids.length)
      await vi.waitFor(() => expect(mocks.server!.sent).toHaveLength(expectedSent))
      expect(mocks.maxInFlight).toBe(4)
    }

    await vi.waitFor(() => expect(isFrameDrawnServerWorkspace(ENV, WT)).toBe(true))
    expect(mocks.server.sent).toHaveLength(300)
    expect(mocks.maxInFlight).toBe(4)
    expect(
      mocks.server
        .layout(WT)!
        .tabs.filter((t) => t.kind === 'browser')
        .map((t) => t.id)
    ).toEqual(ids)

    // Closing the stream while entries wait frees them without sending any more.
    harness.uninstallAll()
    const store2 = harness.mirroredStore()
    store2.setState(desktopBrowserTabState(ids.slice(0, 12)))
    configurePairedServer(store2, OWN_DEVICE)
    mocks.streams = createFakeLayoutStreams()
    mocks.server = createFakeServerMain(mocks.streams, {
      [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
    })
    mocks.server.answer = 'pending'
    harness.install(store2)
    mocks.server.connect(mocks.streams.openTo(ENV))
    await vi.waitFor(() => expect(mocks.server!.sent).toHaveLength(4))

    harness.uninstallAll()
    mocks.server.release(4)
    await settle()
    expect(mocks.server.sent).toHaveLength(4)
  })
})
