import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const { windowsById, ipcMainHolder } = vi.hoisted(() => {
  const holder: { current: EventEmitter | null } = { current: null }
  return {
    windowsById: new Map<number, BrowserWindow>(),
    ipcMainHolder: holder
  }
})

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const { tmpdir } = await import('node:os')
  const ipcMain = new Emitter()
  ipcMainHolder.current = ipcMain
  return {
    app: { getPath: () => tmpdir() },
    BrowserWindow: {
      fromId: (id: number) => windowsById.get(id) ?? null,
      getFocusedWindow: () => null
    },
    ipcMain,
    session: { fromPartition: () => ({}) },
    webContents: { fromId: () => null }
  }
})

import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { watchBrowserWindowReadiness } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { electronRendererWindows } from '../../../host/electron-renderer-windows'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { RuntimeBrowserProfiles } from '../commands/browser-profiles'
import { RuntimeBrowserTabClose } from './browser-tab-close'
import { activateBrowserTabInRenderer } from './browser-tab-renderer-activate'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'
import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import type { BrowserTargetWindowHost } from './browser-target-window'

const cleanups: (() => void)[] = []

function createFakeWindow(id: number, key = MAIN_WINDOW_KEY, kind: AppWindowKind = 'main') {
  let destroyed = false
  const [win, wc, ipc] = [new EventEmitter(), new EventEmitter(), new EventEmitter()]
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  Object.assign(wc, {
    id: id + 100,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    ipc,
    send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload })
  })
  Object.assign(win, { id, isDestroyed: () => destroyed, isFocused: () => false, webContents: wc })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter + fields satisfy BrowserWindow for registry, readiness, and reply relays.
  const typed = win as unknown as BrowserWindow
  windowsById.set(id, typed)
  registerAppWindow(typed, { kind, restore: 'none', windowKey: key })
  watchBrowserWindowReadiness(typed, { isMain: kind === 'main' })
  cleanups.push(() => {
    if (!destroyed) {
      destroyed = true
      wc.emit('destroyed')
      win.emit('closed')
    }
  })
  return {
    sent,
    ready: () => ipc.emit('browser:tabRequestsReady'),
    reply: (channel: string, payload: Record<string, unknown>) =>
      ipcMainHolder.current!.emit(channel, { sender: wc }, payload)
  }
}

const mainHost: BrowserTargetWindowHost = {
  getAuthoritativeWindowId: () => 1,
  ownerWindowKeyForBrowserTarget: () => MAIN_WINDOW_KEY
}

function createRuntimeClose() {
  const bridge = {
    getRegisteredTabs: () => new Map([['page-1', 201]]),
    getRegisteredPageWebContentsId: () => 201,
    getActiveWebContentsId: () => 201,
    getActivePageId: () => 'page-1'
  }
  const queries: ConstructorParameters<typeof RuntimeBrowserTabClose>[0] = {
    browserTabList: async () => ({ tabs: [] }),
    browserTabCurrent: async () => {
      throw new Error('unused')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test host implements every method RuntimeBrowserTabClose.browserTabClose calls on this path.
  const host = {
    getRuntimeBrowserPageRegistry: () => ({ getPage: () => null }),
    resolveBrowserWorkspace: async () => ({ id: 'ws-1' }),
    getBrowserHostLeaseRegistry: () => null,
    retireRuntimeOwnedBrowserSessionTab: () => false,
    notifyHeadlessBrowserSessionTabsChanged: () => {},
    notifyBrowserPageList: () => {},
    getAgentBrowserBridge: () => bridge,
    resolveWorkspaceSelector: async () => ({ id: 'ws-1' }),
    getAvailableAuthoritativeWindowId: () => 1,
    getOffscreenBrowserBackend: () => null,
    getAuthoritativeWindowId: () => 1,
    ownerWindowKeyForBrowserTarget: () => MAIN_WINDOW_KEY
  } as unknown as ConstructorParameters<typeof RuntimeBrowserTabClose>[1]
  return new RuntimeBrowserTabClose(queries, host, {
    resolveBrowserCommandTarget: async () => ({ worktreeId: 'ws-1', browserPageId: 'page-1' }),
    retireGhostBrowserSessionRow: () => false
  })
}

function createRuntimeProfiles() {
  vi.spyOn(browserSessionRegistry, 'getProfile').mockImplementation((id) =>
    id === 'prof-2'
      ? {
          id: 'prof-2',
          label: 'Work',
          partition: 'persist:prof-2',
          scope: 'isolated',
          source: null,
          createdAt: 0
        }
      : null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test host implements every method RuntimeBrowserProfiles.browserTabSetProfile calls on this path.
  const host = {
    getRuntimeId: () => 'rt-1',
    getAuthoritativeWindowId: () => 1,
    getAvailableAuthoritativeWindowId: () => 1,
    ownerWindowKeyForBrowserTarget: () => MAIN_WINDOW_KEY,
    getOffscreenBrowserBackend: () => null,
    getRuntimeBrowserPageRegistry: () => ({ getPage: () => null }),
    getBrowserHostLeaseRegistry: () => null,
    notifyBrowserPageList: () => {}
  } as unknown as ConstructorParameters<typeof RuntimeBrowserProfiles>[0]
  const targets: ConstructorParameters<typeof RuntimeBrowserProfiles>[1] = {
    requireAgentBrowserBridge: () => {
      throw new Error('unused')
    },
    resolveBrowserCommandTarget: async () => ({ worktreeId: 'ws-1', browserPageId: 'page-1' })
  }
  const catalog: ConstructorParameters<typeof RuntimeBrowserProfiles>[2] = {
    describeBrowserTab: () => {
      throw new Error('unused')
    },
    describeClientHostedBrowserTab: () => {
      throw new Error('unused')
    },
    resolveClientHostedBrowserPage: async () => undefined
  }
  return new RuntimeBrowserProfiles(
    host,
    targets,
    catalog,
    { browserTabCreate: async () => ({ browserPageId: 'page-1' }) },
    { replace: async (_id, fn) => fn() },
    { browserTabClose: async () => ({ closed: true }) }
  )
}

function trackOutcome(promise: Promise<unknown>) {
  const state: {
    outcome: { status: 'resolved'; value: unknown } | { status: 'rejected'; message: string } | null
  } = {
    outcome: null
  }
  void promise.then(
    (value) => {
      state.outcome = { status: 'resolved', value }
    },
    (error: unknown) => {
      state.outcome = {
        status: 'rejected',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  )
  return state
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  cleanups.splice(0).forEach((fn) => fn())
  setRuntimeDesktopSurface(null)
  resetAppWindowRegistryForTests()
  windowsById.clear()
  ipcMainHolder.current?.removeAllListeners()
})

describe('browser tab command single timeout budget', () => {
  const commands = [
    {
      name: 'tab create',
      run: () =>
        createBrowserTabInRenderer(mainHost, 'https://example.com', 'ws-1', undefined, undefined),
      timeoutMs: 10_000,
      error: 'Tab creation timed out'
    },
    {
      name: 'client-hosted tab create',
      run: () =>
        createBrowserTabInRenderer(
          mainHost,
          'https://example.com',
          undefined,
          undefined,
          undefined,
          true,
          undefined,
          undefined,
          undefined,
          'source-page-1'
        ),
      timeoutMs: 60_000,
      error: 'Tab creation timed out'
    },
    {
      name: 'runtime tab close',
      run: () => createRuntimeClose().browserTabClose({ page: 'page-1' }),
      timeoutMs: 10_000,
      error: 'Tab close timed out'
    },
    {
      name: 'tab profile set',
      run: () =>
        createRuntimeProfiles().browserTabSetProfile({ profileId: 'prof-2', page: 'page-1' }),
      timeoutMs: 10_000,
      error: 'Tab profile update timed out'
    },
    {
      name: 'tab activate',
      run: () => activateBrowserTabInRenderer(1, 'page-1'),
      timeoutMs: 10_000,
      error: 'Tab activation timed out'
    }
  ]

  it.each(commands)(
    'caps $name at one $timeoutMs ms timeout on a stalled window',
    async ({ run, timeoutMs, error }) => {
      vi.useFakeTimers()
      setRuntimeDesktopSurface({ ...electronRendererWindows, showNotification: () => false })
      createFakeWindow(1)

      const state = trackOutcome(run())
      await vi.advanceTimersByTimeAsync(timeoutMs - 1)
      expect(state.outcome).toBeNull()

      await vi.advanceTimersByTimeAsync(1)
      expect(state.outcome).toEqual({ status: 'rejected', message: error })
    }
  )

  it('dispatches after the 7s readiness cap on a slow-but-live window and preserves 53s reply headroom for client-hosted creates', async () => {
    vi.useFakeTimers()
    setRuntimeDesktopSurface({ ...electronRendererWindows, showNotification: () => false })
    const main = createFakeWindow(1)

    const normal = createBrowserTabInRenderer(
      mainHost,
      'https://example.com',
      'ws-1',
      undefined,
      undefined
    )
    const clientHosted = createBrowserTabInRenderer(
      mainHost,
      'https://example.com',
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      'source-page-1'
    )

    await vi.advanceTimersByTimeAsync(6_999)
    expect(main.sent).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(main.sent).toHaveLength(2)
    main.reply('browser:tabCreateReply', {
      requestId: main.sent[0]!.payload.requestId,
      browserPageId: 'page-normal'
    })
    await expect(normal).resolves.toEqual({ browserPageId: 'page-normal' })

    // Client-hosted create still has the full 53s reply budget after the 7s readiness cap.
    await vi.advanceTimersByTimeAsync(52_999)
    main.reply('browser:tabCreateReply', {
      requestId: main.sent[1]!.payload.requestId,
      browserPageId: 'page-client-hosted'
    })
    await expect(clientHosted).resolves.toEqual({ browserPageId: 'page-client-hosted' })
  })

  it('shares the remaining 10s budget across ownership hops and extension close after readiness completes', async () => {
    vi.useFakeTimers()
    setRuntimeDesktopSurface({ ...electronRendererWindows, showNotification: () => false })
    const first = createFakeWindow(1, MAIN_WINDOW_KEY, 'main')
    const second = createFakeWindow(2, 'ws-win-2', 'workspace')
    let ownerKey: string = MAIN_WINDOW_KEY
    const movingHost: BrowserTargetWindowHost = {
      getAuthoritativeWindowId: () => 1,
      ownerWindowKeyForBrowserTarget: () => ownerKey
    }

    const createState = trackOutcome(
      createBrowserTabInRenderer(movingHost, 'https://example.com', 'ws-1', undefined, undefined)
    )
    const extCloseState = trackOutcome(closeBrowserTabInRenderer(1, 'page-1', undefined))

    await vi.advanceTimersByTimeAsync(2_000)
    ownerKey = 'ws-win-2'
    first.ready()
    await vi.advanceTimersByTimeAsync(2_000)
    second.ready()
    await vi.advanceTimersByTimeAsync(0)

    expect(second.sent).toHaveLength(1)
    expect(first.sent).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5_999)
    expect(createState.outcome).toBeNull()
    expect(extCloseState.outcome).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    expect(createState.outcome).toEqual({ status: 'rejected', message: 'Tab creation timed out' })
    expect(extCloseState.outcome).toEqual({ status: 'rejected', message: 'Tab close timed out' })
  })
})
