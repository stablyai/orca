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
import {
  wsClaim,
  wsId,
  wt
} from '../../../../shared/window-ownership/window-ownership.test-fixture'
import { watchBrowserWindowReadiness } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import { electronRendererWindows } from '../../../host/electron-renderer-windows'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { resolveBrowserTargetOwnerWindowKey } from '../../window-ownership/browser-target-window-owner'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import {
  resolveBrowserTargetWindowId,
  resolveReadyBrowserTargetWindowId,
  type BrowserTargetWindowHost
} from './browser-target-window'
import {
  build,
  testContext
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'

const REMOTE_HOST = toRuntimeExecutionHostId('env-remote')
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

  it('routes moved workspaces and remote/floating twins in O(1), awaits readiness, and refuses dead owners', async () => {
    const remotePopLayout = build(testContext(), [
      {
        type: 'openBrowserTab',
        workspace: WS_POPOUT,
        tabId: 'p-rt',
        browserTabId: 'p-rt',
        pageId: 'p-rt'
      }
    ]).model.workspaces[WS_POPOUT]
    const base = createNoopWindowOwnershipPorts()
    const yes = () => true
    const ownership = new WindowOwnershipService({
      catalog: {
        ...base.catalog,
        getMembershipInput: () => ({
          rows: [
            wt(WS_MAIN, 'repo-a'),
            wt(WS_POPOUT, 'repo-a'),
            wt(WS_MAIN, 'repo-a', { hostId: REMOTE_HOST }),
            wt(FLOATING_TERMINAL_WORKTREE_ID, 'floating', { hostId: REMOTE_HOST })
          ]
        }),
        findWorkspaceRow: () => ({ exists: true, isArchived: false })
      },
      windows: {
        ...base.windows,
        isLive: yes,
        isReady: yes,
        openWindow: yes,
        waitUntilReady: async () => true
      }
    })
    const findUnscoped = vi.fn(() => null)
    const runtime = {
      windowOwnership: ownership,
      remoteServerLayouts: {
        readWorkspace: (ws: string) =>
          ws === wsId(WS_POPOUT, REMOTE_HOST) ? remotePopLayout : undefined,
        partitions: { activePureEnvs: new Set(['env-remote']) }
      },
      resolveWorkspaceIdentity: (id: string, h?: ExecutionHostId | null) =>
        wsId(id, h ?? LOCAL_EXECUTION_HOST_ID),
      findWorkspaceForBrowserPage: findUnscoped,
      findWorkspaceForTab: findUnscoped
    }
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: () => false,
      sendToWindow: () => false,
      requestRenderer: () => Promise.reject(new Error('unused'))
    })
    const main = reg('main', MAIN_WINDOW_KEY, 1)
    const hostFor = (id: number): BrowserTargetWindowHost => ({
      getAuthoritativeWindowId: () => id,
      ownerWindowKeyForBrowserTarget: (t) =>
        resolveBrowserTargetOwnerWindowKey(runtime, t, {
          getRepo: (r) => (r === 'repo-a' ? { id: r } : undefined)
        })
    })
    const host = hostFor(1)
    const pop = async (ws: string, id: number, h?: ExecutionHostId, ready = true) => {
      const c = await ownership.claim(wsClaim(ws, undefined, h), 'new-window', { cause: 'user' })
      if (!c.ok) {
        throw new Error(c.code)
      }
      return { key: c.windowKey, ...reg('workspace', c.windowKey, id, ready) }
    }
    const popout = await pop(WS_POPOUT, 7, undefined, false)
    const ready = (w: BrowserTargetWindowHost, worktreeId: string) =>
      resolveReadyBrowserTargetWindowId(w, { worktreeId }, 1_000)
    const pending = ready(host, WS_POPOUT)
    await expect(
      resolveReadyBrowserTargetWindowId(host, { worktreeId: WS_POPOUT }, 10)
    ).rejects.toThrow('No renderer window became ready in time')
    popout.ready()
    expect(await pending).toBe(7)
    const spy = vi.spyOn(host, 'ownerWindowKeyForBrowserTarget')
    expect(await ready(host, WS_POPOUT)).toBe(7)
    expect(spy).toHaveBeenCalledTimes(1)
    await pop(WS_MAIN, 12, REMOTE_HOST)
    await pop(FLOATING_TERMINAL_WORKTREE_ID, 13, REMOTE_HOST)
    expect(
      [
        { worktreeId: WS_POPOUT, browserPageId: 'p-local' },
        { worktreeId: WS_MAIN },
        { worktreeId: WS_MAIN, hostId: REMOTE_HOST },
        { worktreeId: WS_POPOUT, browserPageId: 'p-rt' },
        { worktreeId: FLOATING_TERMINAL_WORKTREE_ID },
        { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, hostId: REMOTE_HOST }
      ].map((t) => resolveBrowserTargetWindowId(host, t))
    ).toEqual([7, 1, 12, 1, 1, 13])
    expect(findUnscoped).not.toHaveBeenCalled()
    main.destroy()
    await expect(ready(hostFor(7), WS_MAIN)).rejects.toThrow('No renderer window available')
    reg('main', MAIN_WINDOW_KEY, 1)
    popout.crash()
    await expect(ready(host, WS_POPOUT)).rejects.toThrow('No renderer window available')
    popout.destroy()
    await ownership.handleWindowUnregistered(popout.key)
    expect(await ready(host, WS_POPOUT)).toBe(1)
  })
})
