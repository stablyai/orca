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
import {
  build,
  testContext
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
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

const [REMOTE_HOST, LEGACY_HOST] = ['env-remote', 'env-legacy'].map(toRuntimeExecutionHostId)
const WS_MAIN = 'repo-a::/main'
const WS_POPOUT = 'repo-a::/popout'
const FLOAT = FLOATING_TERMINAL_WORKTREE_ID
const cleanups: (() => void)[] = []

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
  const destroy = () =>
    void (!destroyed && ((destroyed = true), wc.emit('destroyed'), win.emit('closed')))
  cleanups.push(destroy)
  return {
    ready: () => ipc.emit('browser:tabRequestsReady'),
    crash: () => ((crashed = true), wc.emit('render-process-gone')),
    destroy
  }
}

describe('browser tab owner-window routing invariants', () => {
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    setRuntimeDesktopSurface(null)
    resetAppWindowRegistryForTests()
    windowsById.clear()
  })

  it('routes moved workspaces and remote/floating twins without cross-host bleed, awaits readiness, and refuses dead owners', async () => {
    const mk = (workspace: string, id: string) =>
      build(testContext(), [
        { type: 'openBrowserTab', workspace, tabId: id, browserTabId: id, pageId: id }
      ]).model.workspaces[workspace]
    const [base, yes, no] = [createNoopWindowOwnershipPorts(), () => true, () => false]
    const ownership = new WindowOwnershipService({
      catalog: {
        ...base.catalog,
        getMembershipInput: () => ({
          rows: [
            wt(WS_MAIN, 'repo-a'),
            wt(WS_POPOUT, 'repo-a'),
            wt(WS_MAIN, 'repo-a', { hostId: REMOTE_HOST }),
            wt(FLOAT, 'floating', { hostId: REMOTE_HOST }),
            wt(FLOAT, 'floating', { hostId: LEGACY_HOST })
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
    const remotePop = mk(WS_POPOUT, 'p-rt')
    const localFloat = { layout: { workspaces: { [FLOAT]: mk(FLOAT, 'p-float') } } }
    const runtime = {
      windowOwnership: ownership,
      remoteServerLayouts: {
        readWorkspace: (ws: string) =>
          ws === wsId(WS_POPOUT, REMOTE_HOST) ? remotePop : undefined,
        partitions: { activePureEnvs: new Set(['env-remote']) }
      },
      workspaceLayoutReads: {
        readPartition: (h: string) => (h === LOCAL_EXECUTION_HOST_ID ? localFloat : null)
      },
      resolveWorkspaceIdentity: (id: string, h?: ExecutionHostId | null) =>
        wsId(id, h ?? LOCAL_EXECUTION_HOST_ID),
      findWorkspaceForBrowserPage: () => null,
      findWorkspaceForTab: () => null
    }
    setRuntimeDesktopSurface({
      ...electronRendererWindows,
      showNotification: no,
      sendToWindow: no,
      requestRenderer: () => Promise.reject(new Error('unused'))
    })
    const main = reg('main', MAIN_WINDOW_KEY, 1)
    const store = { getRepo: (r: string) => (r === 'repo-a' ? { id: r } : undefined) }
    const hostFor = (id: number): BrowserTargetWindowHost => ({
      getAuthoritativeWindowId: () => id,
      ownerWindowKeyForBrowserTarget: (t) => resolveBrowserTargetOwnerWindowKey(runtime, t, store)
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
    const ready = (w: BrowserTargetWindowHost, worktreeId: string, ms = 1_000) =>
      resolveReadyBrowserTargetWindowId(w, { worktreeId }, ms)
    const pending = ready(host, WS_POPOUT)
    expect(await ready(host, WS_POPOUT, 0)).toBe(7)
    popout.ready()
    expect([await pending, await ready(host, WS_POPOUT)]).toEqual([7, 7])
    await pop(WS_MAIN, 12, REMOTE_HOST)
    await pop(FLOAT, 13, REMOTE_HOST)
    await pop(FLOAT, 14, LEGACY_HOST)
    expect(
      [
        { worktreeId: WS_POPOUT, browserPageId: 'p-local' },
        { worktreeId: WS_MAIN },
        { worktreeId: WS_MAIN, hostId: REMOTE_HOST },
        { worktreeId: WS_POPOUT, browserPageId: 'p-rt' },
        { worktreeId: FLOAT, browserPageId: 'p-float' },
        { worktreeId: FLOAT, hostId: REMOTE_HOST }
      ].map((t) => resolveBrowserTargetWindowId(host, t))
    ).toEqual([7, 1, 12, 1, 1, 13])
    main.crash()
    const mainReload = ready(host, WS_MAIN)
    main.ready()
    expect(await mainReload).toBe(1)
    main.destroy()
    await expect(ready(hostFor(7), WS_MAIN)).rejects.toThrow('No renderer window')
    reg('main', MAIN_WINDOW_KEY, 1)
    popout.crash()
    await expect(ready(host, WS_POPOUT)).rejects.toThrow('No renderer window')
    popout.destroy()
    await ownership.handleWindowUnregistered(popout.key)
    expect(await ready(host, WS_POPOUT)).toBe(1)
  })
})
