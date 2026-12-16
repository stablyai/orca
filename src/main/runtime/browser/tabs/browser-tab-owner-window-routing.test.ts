import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const { windowsById } = vi.hoisted(() => ({ windowsById: new Map<number, BrowserWindow>() }))
vi.mock('electron', () => ({
  BrowserWindow: {
    fromId: (id: number) => windowsById.get(id) ?? null,
    getFocusedWindow: () => null
  }
}))

import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import {
  build,
  testContext
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import {
  wsClaim,
  wsId,
  wt
} from '../../../../shared/window-ownership/window-ownership.test-fixture'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '../../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { watchBrowserWindowReadiness } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import { electronRendererWindows } from '../../../host/electron-renderer-windows'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { runInRemoteCliBrowserScope } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { resolveBrowserTargetOwnerWindowKey } from '../../window-ownership/browser-target-window-owner'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import {
  resolveBrowserTargetWindowId,
  resolveReadyBrowserTargetWindowId,
  type BrowserTargetWindowHost
} from './browser-target-window'
import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'

const REMOTE_ENV = 'env-remote'
const REMOTE_HOST = toRuntimeExecutionHostId(REMOTE_ENV)
const [WS_MAIN, WS_POPOUT] = ['repo-a::/main', 'repo-a::/popout']

function reg(kind: AppWindowKind, key: string, id: number, ready = true) {
  let [destroyed, crashed] = [false, false]
  const [win, wc, ipc] = [new EventEmitter(), new EventEmitter(), new EventEmitter()]
  Object.assign(wc, { id: id + 100, isDestroyed: () => destroyed, isCrashed: () => crashed, ipc })
  Object.assign(win, { id, isDestroyed: () => destroyed, isFocused: () => false, webContents: wc })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter + fields satisfy BrowserWindow members read by registry, readiness, and electronRendererWindows.
  const typed = win as unknown as BrowserWindow
  windowsById.set(id, typed)
  registerAppWindow(typed, { kind, restore: 'none', windowKey: key })
  watchBrowserWindowReadiness(typed, { isMain: kind === 'main' })
  if (ready) {
    ipc.emit('browser:tabRequestsReady')
  }
  return {
    ready: () => ipc.emit('browser:tabRequestsReady'),
    crash: () => ((crashed = true), wc.emit('render-process-gone')),
    destroy: () => ((destroyed = true), wc.emit('destroyed'), win.emit('closed'))
  }
}

describe('browser tab owner-window routing invariants', () => {
  afterEach(() => {
    setRuntimeDesktopSurface(null)
    resetAppWindowRegistryForTests()
    windowsById.clear()
  })

  it('routes moved workspaces, tab windows, remote/floating twins, and refuses dead owners', async () => {
    const ctx = testContext()
    const bt = (workspace: string, id: string) =>
      ({ type: 'openBrowserTab', workspace, tabId: id, browserTabId: id, pageId: id }) as const
    let model = build(ctx, [
      { type: 'createTerminalTab', workspace: WS_MAIN, tabId: 'term-main' },
      bt(WS_MAIN, 'p-s'),
      bt(WS_POPOUT, 'p-rt')
    ]).model
    const remotePopId = wsId(WS_POPOUT, REMOTE_HOST)
    const readWs = (ws: string) => model.workspaces[ws === wsId(WS_MAIN) ? WS_MAIN : WS_POPOUT]
    const base = createNoopWindowOwnershipPorts()
    const rows = [
      wt(WS_MAIN, 'repo-a'),
      wt(WS_POPOUT, 'repo-a'),
      wt(WS_MAIN, 'repo-a', { hostId: REMOTE_HOST }),
      wt(FLOATING_TERMINAL_WORKTREE_ID, 'floating', { hostId: REMOTE_HOST })
    ]
    const yes = () => true
    const ownership = new WindowOwnershipService({
      catalog: {
        ...base.catalog,
        getMembershipInput: () => ({ rows }),
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        hasProject: yes
      },
      windows: {
        ...base.windows,
        isLive: yes,
        isReady: yes,
        openWindow: yes,
        waitUntilReady: async () => true,
        requestRelease: async (_k, r) => ({ transferId: r.transferId, heldInput: {} })
      },
      layout: {
        ...base.layout,
        readWorkspace: readWs,
        applyInCommit: async (ws, cmd, commit, visibility) => {
          const out = applyLayoutCommand(model, cmd, { ...ctx, visibility })
          if (!out.ok) {
            return out
          }
          model = out.model
          commit(out.result, readWs(ws))
          return { ok: true, result: out.result }
        }
      }
    })
    const findMain = (id: string) => (id === 'p-s' ? wsId(WS_MAIN) : null)
    const runtime = {
      windowOwnership: ownership,
      remoteServerLayouts: {
        readWorkspace: (ws: string) =>
          ws === remotePopId ? model.workspaces[WS_POPOUT] : undefined,
        partitions: { activePureEnvs: new Set([REMOTE_ENV]) }
      },
      resolveWorkspaceIdentity: (id: string, h?: ExecutionHostId | null) =>
        wsId(id, h ?? LOCAL_EXECUTION_HOST_ID),
      findWorkspaceForBrowserPage: findMain,
      findWorkspaceForTab: findMain
    }
    const store = { getRepo: (r: string) => (r === 'repo-a' ? { id: r } : undefined) }
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: () => false,
      sendToWindow: () => false,
      requestRenderer: () => Promise.reject(new Error('unused'))
    })
    const main = reg('main', MAIN_WINDOW_KEY, 1)
    const hostFor = (id: number): BrowserTargetWindowHost => ({
      getAuthoritativeWindowId: () => id,
      ownerWindowKeyForBrowserTarget: (t) => resolveBrowserTargetOwnerWindowKey(runtime, t, store)
    })
    const host = hostFor(1)
    const keyOf = async (p: Promise<{ ok: true; windowKey: string } | { ok: false }>) => {
      const c = await p
      if (!c.ok) {
        throw new Error('claim failed')
      }
      return c.windowKey
    }
    const claimWs = (ws: string, h?: ExecutionHostId) =>
      keyOf(ownership.claim(wsClaim(ws, undefined, h), 'new-window', { cause: 'user' }))
    const popKey = await claimWs(WS_POPOUT)
    const popout = reg('workspace', popKey, 7, false)
    const ready = (w: BrowserTargetWindowHost, worktreeId: string) =>
      resolveReadyBrowserTargetWindowId(w, { worktreeId }, 1_000)
    const pending = ready(host, WS_POPOUT)
    await expect(
      resolveReadyBrowserTargetWindowId(host, { worktreeId: WS_POPOUT }, 10)
    ).rejects.toThrow('No renderer window became ready in time')
    popout.ready()
    expect(await pending).toBe(7)
    const tabSpec = {
      kind: 'tab',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: WS_MAIN,
      tabId: 'p-s'
    } as const
    reg('tab', await keyOf(ownership.groups.claimTab(tabSpec, 'new-window', { cause: 'user' })), 9)
    reg('workspace', await claimWs(WS_MAIN, REMOTE_HOST), 12)
    reg('workspace', await claimWs(FLOATING_TERMINAL_WORKTREE_ID, REMOTE_HOST), 13)
    expect(
      [
        { tabId: 'p-s' },
        { worktreeId: WS_MAIN, browserPageId: 'p-s' },
        { worktreeId: WS_MAIN },
        { worktreeId: WS_MAIN, hostId: REMOTE_HOST },
        { worktreeId: WS_POPOUT, browserPageId: 'p-rt' },
        { worktreeId: FLOATING_TERMINAL_WORKTREE_ID },
        { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, hostId: REMOTE_HOST }
      ].map((t) => resolveBrowserTargetWindowId(host, t))
    ).toEqual([9, 9, 1, 12, 1, 1, 13])

    main.destroy()
    await expect(ready(hostFor(7), WS_MAIN)).rejects.toThrow('No renderer window available')
    reg('main', MAIN_WINDOW_KEY, 1)
    popout.crash()
    await expect(ready(host, WS_POPOUT)).rejects.toThrow('No renderer window available')
    popout.destroy()
    await ownership.handleWindowUnregistered(popKey)
    expect(await ready(host, WS_POPOUT)).toBe(1)
  })

  // 0ms mirrors whenBrowserWindowReady (ready now, or false when the wait ends); the timed
  // wait below ends at the deadline, so only the 0ms recheck can still accept the new owner.
  function deadlineMoveHarness(newOwnerReady: boolean) {
    let now = 1_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    let ownerId = 7
    const waits: [number, number][] = []
    const readyByWindow = new Map([
      [7, false],
      [1, newOwnerReady]
    ])
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      windowIdOfKey: () => ownerId,
      hasLiveRenderer: () => true,
      whenBrowserTabsReady: async (id, timeoutMs) => {
        waits.push([id, timeoutMs])
        if (timeoutMs === 0) {
          return readyByWindow.get(id) ?? false
        }
        ownerId = 1
        now += timeoutMs
        return false
      }
    })
    const host: BrowserTargetWindowHost = {
      getAuthoritativeWindowId: () => ownerId,
      ownerWindowKeyForBrowserTarget: () => 'workspace-key'
    }
    return { host, waits, restoreNow: () => nowSpy.mockRestore() }
  }

  it('accepts a ready new owner when the old owner wait consumed the deadline', async () => {
    const { host, waits, restoreNow } = deadlineMoveHarness(true)
    try {
      await expect(
        resolveReadyBrowserTargetWindowId(host, { worktreeId: WS_POPOUT }, 5_000)
      ).resolves.toBe(1)
      expect(waits).toContainEqual([1, 0])
    } finally {
      restoreNow()
    }
  })

  it('still refuses at the deadline when the new owner is not ready', async () => {
    const { host, waits, restoreNow } = deadlineMoveHarness(false)
    try {
      await expect(
        resolveReadyBrowserTargetWindowId(host, { worktreeId: WS_POPOUT }, 5_000)
      ).rejects.toThrow('No renderer window became ready in time')
      expect(waits).toContainEqual([1, 0])
    } finally {
      restoreNow()
    }
  })

  it('does not dispatch a bridged create after sharing ends during the readiness wait', async () => {
    const revoked = new AbortController()
    const requestRenderer = vi.fn(async () => ({ requestId: 'r1', browserPageId: 'page-1' }))
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: () => false,
      whenBrowserTabsReady: async () => {
        revoked.abort()
        return true
      },
      requestRenderer: requestRenderer as never
    })
    const host: BrowserTargetWindowHost = {
      getAuthoritativeWindowId: () => 1,
      ownerWindowKeyForBrowserTarget: () => null
    }
    await expect(
      runInRemoteCliBrowserScope(
        'ws-1',
        () => createBrowserTabInRenderer(host, 'https://example.com', 'ws-1', undefined, undefined),
        revoked.signal
      )
    ).rejects.toMatchObject({ code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE })
    expect(requestRenderer).not.toHaveBeenCalled()
  })

  it('does not dispatch a bridged close after sharing ends during owner resolution', async () => {
    const requestRenderer = vi.fn(async () => ({ requestId: 'r1' }))
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: () => false,
      whenBrowserTabsReady: async () => true,
      requestRenderer: requestRenderer as never
    })
    // Runtime close resolves the owner first (skipReadinessWait in the helper);
    // sharing ends during that resolution, before the helper is entered.
    const revokedDuringResolution = new AbortController()
    await expect(
      runInRemoteCliBrowserScope(
        'ws-1',
        async () => {
          revokedDuringResolution.abort()
          await closeBrowserTabInRenderer(1, 'page-1', 'ws-1', { skipReadinessWait: true })
        },
        revokedDuringResolution.signal
      )
    ).rejects.toMatchObject({ code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE })
    expect(requestRenderer).not.toHaveBeenCalled()

    // The helper's own readiness wait: sharing ends while it waits.
    const revokedDuringWait = new AbortController()
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: () => false,
      whenBrowserTabsReady: async () => {
        revokedDuringWait.abort()
        return true
      },
      requestRenderer: requestRenderer as never
    })
    await expect(
      runInRemoteCliBrowserScope(
        'ws-1',
        () => closeBrowserTabInRenderer(1, 'page-1', 'ws-1'),
        revokedDuringWait.signal
      )
    ).rejects.toMatchObject({ code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE })
    expect(requestRenderer).not.toHaveBeenCalled()
  })
})
