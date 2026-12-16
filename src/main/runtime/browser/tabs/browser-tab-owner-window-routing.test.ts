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
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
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
import { watchBrowserWindowReadiness } from '../../../browser/guest-lifecycle/browser-main-window-readiness'
import { electronRendererWindows } from '../../../host/electron-renderer-windows'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import {
  setRuntimeDesktopSurface,
  type RendererReply
} from '../../construction/runtime-desktop-surface'
import { resolveBrowserTargetOwnerWindowKey } from '../../window-ownership/browser-target-window-owner'
import { RuntimeSplitWorkspaces } from '../../window-ownership/runtime-split-workspace-layout'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import type { BrowserOwnerWindowTarget } from '../commands/browser-command-contracts'
import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import {
  resolveBrowserTargetWindow,
  sendBrowserActivateViewToOwner,
  type BrowserTargetWindowHost
} from './browser-target-window'

const [MAIN_ID, POPOUT_ID, TAB_WIN_ID] = [1, 7, 9]
const REMOTE_HOST = toRuntimeExecutionHostId('env-remote')
const [WS_MAIN, WS_POPOUT, WS_REMOTE] = ['repo-a::/main', 'repo-a::/popout', 'repo-r::/remote']
const WS_REMOTE_ID = wsId(WS_REMOTE, REMOTE_HOST)

function registerWin(kind: AppWindowKind, key: string, id: number, wcId: number, ready = true) {
  let [destroyed, crashed] = [false, false]
  const [win, wc, ipc] = [new EventEmitter(), new EventEmitter(), new EventEmitter()]
  Object.assign(wc, { id: wcId, isDestroyed: () => destroyed, isCrashed: () => crashed, ipc })
  Object.assign(win, {
    id,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    webContents: wc
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter + assigned fields satisfy BrowserWindow fields read by registry, readiness, and electronRendererWindows.
  const typed = win as unknown as BrowserWindow
  windowsById.set(id, typed)
  registerAppWindow(typed, { kind, restore: 'none', windowKey: key })
  watchBrowserWindowReadiness(typed, { isMain: kind === 'main' })
  if (ready) {
    ipc.emit('browser:tabRequestsReady')
  }
  return {
    ready: () => ipc.emit('browser:tabRequestsReady'),
    navigate: () => wc.emit('did-navigate'),
    crash: () => ((crashed = true), wc.emit('render-process-gone')),
    destroy: () => ((destroyed = true), wc.emit('destroyed'), win.emit('closed'))
  }
}

function openTab(
  host: BrowserTargetWindowHost,
  worktreeId: string | undefined,
  opts?: { fromTabId?: string; ownerPageId?: string }
) {
  return createBrowserTabInRenderer(
    host,
    'https://example.com',
    worktreeId,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    opts?.fromTabId ? { direction: 'right', fromTabId: opts.fromTabId } : undefined,
    undefined,
    opts?.ownerPageId ? { ownerPageId: opts.ownerPageId } : undefined
  )
}

function setupHarness() {
  const ctx = testContext()
  const bt = (workspace: string, tabId: string, browserTabId: string, pageId: string) =>
    ({ type: 'openBrowserTab', workspace, tabId, browserTabId, pageId }) as const
  let model = build(ctx, [
    { type: 'createTerminalTab', workspace: WS_MAIN, tabId: 'term-main' },
    { type: 'createTerminalTab', workspace: WS_POPOUT, tabId: 'term-popout' },
    bt(WS_MAIN, 'tab-side', 'bt-side', 'page-side')
  ]).model
  const remoteModel = build(ctx, [bt(WS_REMOTE, 'tab-remote', 'bt-remote', 'page-remote')]).model
  const localIds = new Map([WS_MAIN, WS_POPOUT].map((k) => [wsId(k), k]))
  const readWorkspace = (ws: WorkspaceIdentity) =>
    ws === WS_REMOTE_ID
      ? remoteModel.workspaces[WS_REMOTE]
      : model.workspaces[localIds.get(ws) ?? '']
  const applyLocal = (
    cmd: Parameters<typeof applyLayoutCommand>[1],
    visibility?: Parameters<typeof applyLayoutCommand>[2]['visibility']
  ) => {
    const out = applyLayoutCommand(model, cmd, { ...ctx, visibility })
    if (out.ok) {
      model = out.model
      return { ok: true as const, result: out.result }
    }
    return out
  }

  const base = createNoopWindowOwnershipPorts()
  const rows = [
    wt(WS_MAIN, 'repo-a'),
    wt(WS_POPOUT, 'repo-a'),
    wt(WS_REMOTE, 'repo-r', { hostId: REMOTE_HOST })
  ]
  const ownership = new WindowOwnershipService({
    catalog: {
      ...base.catalog,
      getMembershipInput: () => ({ rows }),
      findWorkspaceRow: (h, k) => ({
        exists: rows.some((r) => r.hostId === h && r.id === k),
        isArchived: false
      }),
      hasProject: () => true
    },
    windows: {
      ...base.windows,
      isLive: () => true,
      isReady: () => true,
      openWindow: () => true,
      waitUntilReady: async () => true,
      requestRelease: async (_k, req) => ({ transferId: req.transferId, heldInput: {} })
    },
    layout: {
      ...base.layout,
      readWorkspace,
      applyInCommit: async (ws, cmd, commit, visibility) => {
        const res = applyLocal(cmd, visibility)
        const layout = res.ok ? readWorkspace(ws) : undefined
        if (res.ok && layout) {
          commit(res.result, layout)
        }
        return res
      }
    }
  })
  const splitWorkspaces = new RuntimeSplitWorkspaces({
    ownership,
    sessionHostOf: () => LOCAL_EXECUTION_HOST_ID,
    readPartition: () => null,
    resolveWorkspace: (k) => wsId(k),
    apply: async (cmd, run) =>
      cmd.type === 'renameTabs' ? { ok: true, result: {} } : applyLocal(cmd, run?.visibility)
  })
  const findLocal = (pred: (ws: (typeof model.workspaces)[string]) => boolean) => {
    const hit = Object.entries(model.workspaces).find(([, ws]) => pred(ws))
    return hit ? wsId(hit[0]) : null
  }
  const ownerWindowKeyForBrowserTarget = (target: BrowserOwnerWindowTarget) =>
    resolveBrowserTargetOwnerWindowKey(
      {
        windowOwnership: ownership,
        remoteServerLayouts: {
          readWorkspace: (ws) =>
            ws === WS_REMOTE_ID ? remoteModel.workspaces[WS_REMOTE] : undefined
        },
        resolveWorkspaceIdentity: (id, hostHint?: ExecutionHostId | null) =>
          wsId(id, hostHint ?? LOCAL_EXECUTION_HOST_ID),
        findWorkspaceForBrowserPage: (id) =>
          findLocal(
            (w) => w.browserTabs?.some((t) => t.id === id || t.pageIds?.includes(id)) === true
          ),
        findWorkspaceForTab: (id) => findLocal((w) => w.tabs.some((t) => t.id === id))
      },
      target,
      (id) => id === WS_MAIN || id === WS_POPOUT
    )

  const keyById = new Map<number, string>([[MAIN_ID, MAIN_WINDOW_KEY]])
  const main = registerWin('main', MAIN_WINDOW_KEY, MAIN_ID, 101)
  const sent: { windowId: number; channel: string }[] = []
  const requested: { windowId: number; channel: string }[] = []
  let seq = 0

  setRuntimeDesktopSurface({
    ...electronRendererWindows,
    showNotification: () => false,
    sendToWindow: (windowId, channel) => {
      sent.push({ windowId, channel })
      return electronRendererWindows.hasLiveRenderer(windowId)
    },
    requestRenderer: async <T extends RendererReply>(
      windowId: number,
      req: { channel: string; payload: object }
    ): Promise<T> => {
      requested.push({ windowId, channel: req.channel })
      const p = req.payload
      const wtId = 'worktreeId' in p && typeof p.worktreeId === 'string' ? p.worktreeId : undefined
      const from =
        'splitFromTabId' in p && typeof p.splitFromTabId === 'string' ? p.splitFromTabId : undefined
      const ws =
        wtId ??
        Object.entries(model.workspaces).find(([, w]) => w.tabs.some((t) => t.id === from))?.[0] ??
        WS_POPOUT
      const n = ++seq
      const reply = await splitWorkspaces.applyClient(
        bt(ws, `tab-b${n}`, `bt-${n}`, `page-${n}`),
        keyById.get(windowId),
        undefined
      )
      const res: RendererReply & { browserPageId?: string; error?: string } = reply.ok
        ? { requestId: 'req', browserPageId: `page-${n}` }
        : { requestId: 'req', error: 'browser_tab_not_found' }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test surface returns the BrowserTabCreateReply shape expected by createBrowserTabInRenderer.
      return res as T
    }
  })
  return {
    ownership,
    main,
    keyById,
    sent,
    requested,
    hostFor: (id: number): BrowserTargetWindowHost => ({
      getAuthoritativeWindowId: () => id,
      ownerWindowKeyForBrowserTarget
    }),
    claimWorkspace: async (hostId: ExecutionHostId, workspaceKey: string) => {
      const claim = await ownership.claim(wsClaim(workspaceKey, undefined, hostId), 'new-window', {
        cause: 'user'
      })
      if (!claim.ok) {
        throw new Error(claim.reason)
      }
      return claim.windowKey
    }
  }
}

describe('browser tab owner-window routing', () => {
  afterEach(() => {
    setRuntimeDesktopSurface(null)
    resetAppWindowRegistryForTests()
    windowsById.clear()
  })

  it('routes create past window_not_owned, awaits secondary readiness, and handles tab-window/remote owners', async () => {
    const h = setupHarness()
    const popoutKey = await h.claimWorkspace(LOCAL_EXECUTION_HOST_ID, WS_POPOUT)
    const popout = registerWin('workspace', popoutKey, POPOUT_ID, 107, false)
    h.keyById.set(POPOUT_ID, popoutKey)
    const host = h.hostFor(MAIN_ID)

    const pending = openTab(host, WS_POPOUT, { fromTabId: 'term-popout' })
    await Promise.resolve()
    expect(h.requested).toEqual([])
    popout.ready()
    expect((await pending).browserPageId).toBe('page-1')
    expect(h.requested).toEqual([{ windowId: POPOUT_ID, channel: 'browser:requestTabCreate' }])

    popout.navigate()
    const mainReady = vi.fn(async () => null)
    const wake = sendBrowserActivateViewToOwner(
      host,
      { worktreeId: WS_POPOUT, browserPageId: 'page-1' },
      () => WS_POPOUT,
      mainReady,
      5_000
    )
    await Promise.resolve()
    expect(h.sent).toEqual([])
    popout.ready()
    await wake
    expect(mainReady).not.toHaveBeenCalled()
    expect(h.sent).toEqual([{ windowId: POPOUT_ID, channel: 'browser:activateView' }])

    const tabClaim = await h.ownership.groups.claimTab(
      { kind: 'tab', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_MAIN, tabId: 'tab-side' },
      'new-window',
      { cause: 'user' }
    )
    if (!tabClaim.ok) {
      throw new Error(tabClaim.reason)
    }
    registerWin('tab', tabClaim.windowKey, TAB_WIN_ID, 109)
    h.keyById.set(TAB_WIN_ID, tabClaim.windowKey)
    await openTab(host, undefined, { fromTabId: 'tab-side' })
    expect(h.requested.at(-1)?.windowId).toBe(TAB_WIN_ID)
    await openTab(host, WS_MAIN, { ownerPageId: 'page-side' })
    expect(h.requested.at(-1)?.windowId).toBe(TAB_WIN_ID)

    const remoteKey = await h.claimWorkspace(REMOTE_HOST, WS_REMOTE)
    registerWin('workspace', remoteKey, 11, 111)
    expect(resolveBrowserTargetWindow(host, { browserPageId: 'page-remote' })).toMatchObject({
      kind: 'live-owner',
      windowId: 11
    })
    expect(resolveBrowserTargetWindow(host, { worktreeId: WS_REMOTE })).toMatchObject({
      kind: 'live-owner',
      windowId: 11
    })
  })

  it('refuses closed or crashed owners instead of misrouting to an unrelated window, and recovers after release', async () => {
    const h = setupHarness()
    const windowKey = await h.claimWorkspace(LOCAL_EXECUTION_HOST_ID, WS_POPOUT)
    const popout = registerWin('workspace', windowKey, POPOUT_ID, 107)
    h.keyById.set(POPOUT_ID, windowKey)

    h.main.destroy()
    await expect(openTab(h.hostFor(POPOUT_ID), WS_MAIN)).rejects.toThrow(
      'No renderer window available'
    )
    expect(h.requested).toEqual([])

    registerWin('main', MAIN_WINDOW_KEY, MAIN_ID, 201)
    const mainHost = h.hostFor(MAIN_ID)
    popout.crash()
    await expect(openTab(mainHost, WS_POPOUT)).rejects.toThrow('No renderer window available')
    expect(h.requested).toEqual([])

    popout.destroy()
    await h.ownership.handleWindowUnregistered(windowKey)
    expect((await openTab(mainHost, WS_POPOUT)).browserPageId).toBe('page-1')
    expect(h.requested).toEqual([{ windowId: MAIN_ID, channel: 'browser:requestTabCreate' }])
  })
})
