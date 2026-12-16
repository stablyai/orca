import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const { windowsById } = vi.hoisted(() => ({ windowsById: new Map<number, BrowserWindow>() }))
vi.mock('electron', () => ({
  BrowserWindow: {
    fromId: (id: number) => windowsById.get(id) ?? null,
    getFocusedWindow: () => null
  }
}))

import {
  LOCAL_EXECUTION_HOST_ID as LOCAL,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID as FLOAT } from '../../../../shared/workspace/identity/floating-workspace-id'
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

const [REMOTE, LEGACY] = ['env-remote', 'env-legacy'].map(toRuntimeExecutionHostId)
const [M, P] = ['repo-a::/main', 'repo-a::/popout']
const cleanups: (() => void)[] = []

function reg(kind: AppWindowKind, key: string, id: number, ready = true) {
  let [destroyed, crashed] = [false, false]
  const [win, wc, ipc] = [new EventEmitter(), new EventEmitter(), new EventEmitter()]
  Object.assign(wc, { id: id + 100, isDestroyed: () => destroyed, isCrashed: () => crashed, ipc })
  Object.assign(win, { id, isDestroyed: () => destroyed, isFocused: () => false, webContents: wc })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter + fields satisfy BrowserWindow for registry and readiness.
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

afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn())
  setRuntimeDesktopSurface(null)
  resetAppWindowRegistryForTests()
  windowsById.clear()
})

it('routes moved workspaces and host twins without cross-host bleed, awaits readiness, and handles dead owners', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test layout provides browserTabs/tabs read by owner routing.
  const mk = (id: string) => ({ browserTabs: [{ id, pageIds: [id] }], tabs: [] }) as never
  const base = createNoopWindowOwnershipPorts()
  const [yes, no, nil] = [() => true, () => false, () => null]
  const rows = [
    wt(M, 'repo-a'),
    wt(P, 'repo-a'),
    wt(M, 'repo-a', { hostId: REMOTE }),
    wt(FLOAT, 'floating', { hostId: REMOTE }),
    wt(FLOAT, 'floating', { hostId: LEGACY })
  ]
  const ownership = new WindowOwnershipService({
    catalog: {
      ...base.catalog,
      getMembershipInput: () => ({ rows }),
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
  const floatPart = { layout: { workspaces: { [FLOAT]: mk('p-float') } } }
  const runtime = {
    windowOwnership: ownership,
    remoteServerLayouts: {
      readWorkspace: (ws: string) => (ws === wsId(P, REMOTE) ? mk('p-rt') : undefined),
      partitions: { activePureEnvs: new Set(['env-remote']) }
    },
    workspaceLayoutReads: { readPartition: (h: string) => (h === LOCAL ? floatPart : null) },
    resolveWorkspaceIdentity: (id: string, h?: ExecutionHostId | null) => wsId(id, h ?? LOCAL),
    findWorkspaceForBrowserPage: nil,
    findWorkspaceForTab: nil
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
    expect(c.ok).toBe(true)
    const key = c.ok ? c.windowKey : ''
    return { key, ...reg('workspace', key, id, ready) }
  }
  const popout = await pop(P, 7, undefined, false)
  const ready = (w: BrowserTargetWindowHost, worktreeId: string, ms = 1_000) =>
    resolveReadyBrowserTargetWindowId(w, { worktreeId }, ms)
  const pending = ready(host, P)
  expect(await ready(host, P, 0)).toBe(7)
  popout.ready()
  expect([await pending, await ready(host, P)]).toEqual([7, 7])
  await pop(M, 12, REMOTE)
  await pop(FLOAT, 13, REMOTE)
  await pop(FLOAT, 14, LEGACY)
  expect(
    [
      { worktreeId: P, browserPageId: 'p-local' },
      { worktreeId: M },
      { worktreeId: M, hostId: REMOTE },
      { worktreeId: P, browserPageId: 'p-rt' },
      { worktreeId: FLOAT, browserPageId: 'p-float' },
      { worktreeId: FLOAT, hostId: REMOTE }
    ].map((t) => resolveBrowserTargetWindowId(host, t))
  ).toEqual([7, 1, 12, 1, 1, 13])
  main.crash()
  const mainReload = ready(host, M)
  main.ready()
  expect(await mainReload).toBe(1)
  main.destroy()
  await expect(ready(hostFor(7), M)).rejects.toThrow('No renderer window')
  reg('main', MAIN_WINDOW_KEY, 1)
  popout.crash()
  await expect(ready(host, P)).rejects.toThrow('No renderer window')
  popout.destroy()
  await ownership.handleWindowUnregistered(popout.key)
  expect(await ready(host, P)).toBe(1)
})
