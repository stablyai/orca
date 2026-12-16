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
import { EMPTY_WORKSPACE_LAYOUT } from '../../../../shared/workspace-layout/workspace-layout-model'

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

  it('routes moved workspaces and remote/floating twins in O(1), awaits readiness, and refuses dead owners', async () => {
    const remotePopId = wsId(WS_POPOUT, REMOTE_HOST)
    const remotePopLayout = {
      ...EMPTY_WORKSPACE_LAYOUT,
      browserTabs: [{ id: 'p-rt', pageIds: ['p-rt'] }]
    }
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
      }
    })
    const findUnscoped = vi.fn(() => null)
    const runtime = {
      windowOwnership: ownership,
      remoteServerLayouts: {
        readWorkspace: (ws: string) => (ws === remotePopId ? remotePopLayout : undefined),
        partitions: { activePureEnvs: new Set([REMOTE_ENV]) }
      },
      resolveWorkspaceIdentity: (id: string, h?: ExecutionHostId | null) =>
        wsId(id, h ?? LOCAL_EXECUTION_HOST_ID),
      findWorkspaceForBrowserPage: findUnscoped,
      findWorkspaceForTab: findUnscoped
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
    const claimWs = async (ws: string, h?: ExecutionHostId) => {
      const c = await ownership.claim(wsClaim(ws, undefined, h), 'new-window', { cause: 'user' })
      if (!c.ok) {
        throw new Error(c.code)
      }
      return c.windowKey
    }
    const popKey = await claimWs(WS_POPOUT)
    const popout = reg('workspace', popKey, 7, false)
    const ready = (w: BrowserTargetWindowHost, worktreeId: string) =>
      resolveReadyBrowserTargetWindowId(w, { worktreeId }, 1_000)
    const pending = ready(host, WS_POPOUT)
    popout.ready()
    expect(await pending).toBe(7)
    // Already-ready window resolves synchronously without re-querying ownership.
    const spy = vi.spyOn(host, 'ownerWindowKeyForBrowserTarget')
    expect(await ready(host, WS_POPOUT)).toBe(7)
    expect(spy).toHaveBeenCalledTimes(1)

    reg('workspace', await claimWs(WS_MAIN, REMOTE_HOST), 12)
    reg('workspace', await claimWs(FLOATING_TERMINAL_WORKTREE_ID, REMOTE_HOST), 13)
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
    await ownership.handleWindowUnregistered(popKey)
    expect(await ready(host, WS_POPOUT)).toBe(1)
  })
})
