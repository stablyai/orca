// Main-process tests for O1 follow-ups: R1/R5 IPC validation, R6 selection, N1/N2, F6 census, F10 short-circuit.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'

const electron = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const ipcListeners = new Map<string, Set<(event: IpcMainEvent, ...args: unknown[]) => void>>()
  const webContentsById = new Map<number, FakeWebContentsLike>()
  const windowByWebContents = new WeakMap<FakeWebContentsLike, FakeWindowLike>()
  return {
    ipcHandlers,
    ipcListeners,
    webContentsById,
    windowByWebContents,
    showSaveDialog: vi.fn(async (_win?: unknown, _opts?: unknown) => ({
      canceled: true,
      filePath: undefined
    }))
  }
})

type FakeWebContentsLike = EventEmitter & {
  id: number
  isDestroyed: () => boolean
  isLoadingMainFrame: () => boolean
  send: (channel: string, ...args: unknown[]) => void
  sent: [string, ...unknown[]][]
  mainFrame: object
  getURL: () => string
}

type FakeWindowLike = EventEmitter & {
  id: number
  webContents: FakeWebContentsLike
  isDestroyed: () => boolean
  isFocused: () => boolean
  isMinimized: () => boolean
  isVisible: () => boolean
  show: () => void
  focus: () => void
  restore: () => void
  destroy: () => void
}

vi.mock('electron', () => ({
  app: {
    focus: vi.fn(),
    getPath: () => '/tmp'
  },
  BrowserWindow: {
    getFocusedWindow: () => null,
    fromWebContents: (wc: FakeWebContentsLike) => electron.windowByWebContents.get(wc) ?? null
  },
  webContents: {
    fromId: (id: number) => electron.webContentsById.get(id)
  },
  dialog: {
    showSaveDialog: electron.showSaveDialog
  },
  shell: {
    openExternal: vi.fn(async () => {})
  },
  ipcMain: {
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    ) => {
      electron.ipcHandlers.set(channel, listener)
    },
    removeHandler: (channel: string) => {
      electron.ipcHandlers.delete(channel)
    },
    on: (channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => {
      let set = electron.ipcListeners.get(channel)
      if (!set) {
        set = new Set()
        electron.ipcListeners.set(channel, set)
      }
      set.add(listener)
    },
    off: (channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => {
      electron.ipcListeners.get(channel)?.delete(listener)
    },
    removeListener: (
      channel: string,
      listener: (event: IpcMainEvent, ...args: unknown[]) => void
    ) => {
      electron.ipcListeners.get(channel)?.delete(listener)
    },
    removeAllListeners: (channel: string) => {
      electron.ipcListeners.delete(channel)
    }
  }
}))

import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  installPluginDesktopFrameServices,
  getPluginDesktopFrameServices
} from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { hasLiveFullWindowOrFallback } from '../../host/full-window-broadcast-port'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../app-window-registry'
import { ownerOf } from '../app-window-routing'
import { createRuntimeNotifierTargets } from '../runtime-notifier/runtime-notifier-targets'
import { installDesktopWindowOwnershipIpc } from './desktop-window-ownership-ipc'
import { selectWorkspace, setSelectWorkspaceMainWindowOpener } from './workspace-selection'

let nextId = 1

function makeWindow(kind?: AppWindowKind, windowKey?: string): FakeWindowLike {
  const id = nextId++
  let destroyed = false
  const sent: [string, ...unknown[]][] = []
  const wc: FakeWebContentsLike = Object.assign(new EventEmitter(), {
    id: id * 100,
    isDestroyed: () => destroyed,
    isLoadingMainFrame: () => false,
    send: (channel: string, ...args: unknown[]) => {
      sent.push([channel, ...args])
    },
    sent,
    mainFrame: {},
    getURL: () => 'file:///index.html'
  })
  const win: FakeWindowLike = Object.assign(new EventEmitter(), {
    id,
    webContents: wc,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    show: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    destroy: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      wc.emit('destroyed')
      win.emit('closed')
    }
  })
  electron.webContentsById.set(wc.id, wc)
  electron.windowByWebContents.set(wc, win)
  if (kind) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindowLike implements the registry surface.
    registerAppWindow(win as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  }
  return win
}

function asBrowserWindow(win: FakeWindowLike): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindowLike implements the tested BrowserWindow surface.
  return win as unknown as BrowserWindow
}

function invokeEvent(win: FakeWindowLike): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers read only event.sender.
  return { sender: win.webContents as unknown as WebContents } as IpcMainInvokeEvent
}

function emitReleased(win: FakeWindowLike, payload: unknown): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ipcMain listeners read only event.sender.
  const event = { sender: win.webContents } as unknown as IpcMainEvent
  for (const listener of electron.ipcListeners.get('ownership:released') ?? []) {
    listener(event, payload)
  }
}

function asRuntime(partial: unknown): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test supplies the runtime methods exercised by the unit under test.
  return partial as OrcaRuntimeService
}

function asPluginRuntimeParam<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the subset of fields read by the unit under test.
  return value as T
}

describe('O1 desktop follow-ups: R1/R5 IPC, R6 selection, N1/N2, F6, F10', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    setWindowOwnershipReader(null)
    setSelectWorkspaceMainWindowOpener(null)
    electron.ipcHandlers.clear()
    electron.ipcListeners.clear()
    electron.webContentsById.clear()
    electron.showSaveDialog.mockClear()
  })

  afterEach(() => {
    setSelectWorkspaceMainWindowOpener(null)
    setWindowOwnershipReader(null)
    resetAppWindowRegistryForTests()
  })

  it('N1. app-window-routing.ownerOf throws instead of silently returning main when unwired', () => {
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/a')
    expect(() => ownerOf(ws)).toThrow('WindowOwnershipReader is not wired')
  })

  it('R6. selectWorkspace delivers ui:activateWorktree for folder workspaces and floating terminal, and returns false when unrecognized', async () => {
    const main = makeWindow('main')
    setWindowOwnershipReader({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
      hasNonMainOwners: () => false
    })

    const folderKey = folderWorkspaceKey('folder-1')
    const folderId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderKey)
    expect(await selectWorkspace(folderId, { focus: false })).toBe(true)
    expect(main.webContents.sent.at(-1)).toEqual([
      'ui:activateWorktree',
      { worktreeId: folderKey, executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])

    const floatingId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, FLOATING_TERMINAL_WORKTREE_ID)
    expect(await selectWorkspace(floatingId, { focus: false })).toBe(true)
    expect(main.webContents.sent.at(-1)).toEqual([
      'ui:activateWorktree',
      { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, executionHostId: LOCAL_EXECUTION_HOST_ID }
    ])

    const sentBefore = main.webContents.sent.length
    const unknownId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'bare-unrecognized-key')
    expect(await selectWorkspace(unknownId, { focus: false })).toBe(false)
    expect(main.webContents.sent.length).toBe(sentBefore)
  })

  it('N2. ownership:select and selectWorkspace ignore ungated openMainWindow overrides and enforce canOpen', async () => {
    const secondary = makeWindow('workspace', 'win-2')
    let allowOpen = false
    const openedMain = makeWindow()
    const ungatedOpen = vi.fn(() => {
      registerAppWindow(asBrowserWindow(openedMain), { kind: 'main', restore: 'none' })
      return asBrowserWindow(openedMain)
    })
    const open = vi.fn(() => {
      registerAppWindow(asBrowserWindow(openedMain), { kind: 'main', restore: 'none' })
      return asBrowserWindow(openedMain)
    })
    setSelectWorkspaceMainWindowOpener({
      canOpen: () => allowOpen,
      open
    })
    setWindowOwnershipReader({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
      hasNonMainOwners: () => false
    })

    const fakeRuntime = asRuntime({
      windowOwnership: {
        claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} })
      }
    })
    // Pass the legacy ungated openMainWindow option at runtime; old code honored it and bypassed canOpen().
    const legacyIpcDeps = Object.assign({ runtime: fakeRuntime }, { openMainWindow: ungatedOpen })
    const ipc = installDesktopWindowOwnershipIpc(legacyIpcDeps)
    try {
      const handler = electron.ipcHandlers.get('ownership:select')!
      // While canOpen() is false (e.g. quitting for update), neither IPC nor selectWorkspace may open main.
      const blocked = await handler(invokeEvent(secondary), {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'repo::/ws1'
      })
      expect(blocked).toEqual({ ok: false })
      expect(ungatedOpen).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()

      const legacySelectOptions = Object.assign({ focus: false }, { openMainWindow: ungatedOpen })
      const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/ws1')
      expect(await selectWorkspace(ws, legacySelectOptions)).toBe(false)
      expect(ungatedOpen).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()

      // Once canOpen() is true, ownership:select opens main via the gated opener and sends ui:activateWorktree.
      allowOpen = true
      const allowed = await handler(invokeEvent(secondary), {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'repo::/ws1'
      })
      expect(allowed).toEqual({ ok: true })
      expect(ungatedOpen).not.toHaveBeenCalled()
      expect(open).toHaveBeenCalledTimes(1)
      expect(openedMain.webContents.sent.at(-1)).toEqual([
        'ui:activateWorktree',
        { repoId: 'repo', worktreeId: 'repo::/ws1', executionHostId: LOCAL_EXECUTION_HOST_ID }
      ])
    } finally {
      ipc.dispose()
    }
  })

  it('R1 + R5. release IPC delivers post-reply follow-up held input scoped strictly to requested workspaces', async () => {
    const source = makeWindow('main')
    const ws1 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/ws1')
    const lateCalls: { ptyId: string; text: string; allowed: Set<WorkspaceIdentity> }[] = []
    const fakeRuntime = asRuntime({
      windowOwnership: {
        claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} })
      }
    })
    const ipc = installDesktopWindowOwnershipIpc({
      runtime: fakeRuntime,
      onLateHeldInput: (ptyId, text, allowedWorkspaces) => {
        lateCalls.push({ ptyId, text, allowed: new Set(allowedWorkspaces) })
      }
    })
    try {
      const releasePromise = ipc.requestWindowRelease(
        MAIN_WINDOW_KEY,
        { transferId: 'tx-1', workspaces: [ws1] },
        5_000
      )
      emitReleased(source, { transferId: 'tx-1', heldInput: { 'pty-1': 'first' } })
      expect(await releasePromise).toEqual({
        transferId: 'tx-1',
        heldInput: { 'pty-1': 'first' }
      })

      // Keys typed between ownership:released and pty:detached arrive in a follow-up message.
      emitReleased(source, { transferId: 'tx-1', heldInput: { 'pty-1': 'after-reply' } })
      expect(lateCalls).toEqual([{ ptyId: 'pty-1', text: 'after-reply', allowed: new Set([ws1]) }])
    } finally {
      ipc.dispose()
    }
  })

  it('F10. single-window fast path skips tab/PTY/browserPage partition scans when no non-main owners exist', () => {
    const main = makeWindow('main')
    const secondary = makeWindow('workspace', 'win-2')
    const ws2 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/ws2')
    let hasNonMain = false

    const findWorkspaceForTab = vi.fn(() => ws2)
    const findWorkspaceForPty = vi.fn(() => ws2)
    const findWorkspaceForBrowserPage = vi.fn(() => ws2)
    const fakeRuntime = asRuntime({
      windowOwnership: {
        ownerOf: (ws: WorkspaceIdentity) => (hasNonMain && ws === ws2 ? 'win-2' : MAIN_WINDOW_KEY),
        hasNonMainOwners: () => hasNonMain,
        // No tab window: every tab, PTY and page resolves to its workspace's owner.
        groups: {
          ownerOfTab: (ws: WorkspaceIdentity) =>
            hasNonMain && ws === ws2 ? 'win-2' : MAIN_WINDOW_KEY,
          ownerOfPty: () => undefined,
          ownerOfBrowserPage: (ws: WorkspaceIdentity) =>
            hasNonMain && ws === ws2 ? 'win-2' : MAIN_WINDOW_KEY
        }
      },
      resolveWorkspaceIdentity: (id: string) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, id),
      findWorkspaceForTab,
      findWorkspaceForPty,
      findWorkspaceForBrowserPage,
      listPtyIdsForWorktree: () => [],
      windowIdReportingWorkspace: () => null
    })

    const sent: { winId: number; channel: string }[] = []
    const targets = createRuntimeNotifierTargets(fakeRuntime, {
      trackedWindows: asPluginRuntimeParam({
        sendToDeliveryWindow: (win: BrowserWindow, channel: string) => {
          sent.push({ winId: win.id, channel })
          return true
        },
        windowById: () => null,
        fallbackFullWindow: () => null
      }),
      detachClientEvents: () => {}
    })

    // With one window (no non-main owners), none of the partition lookup scans run.
    targets.sendToTabOwner('tab-2', 'ui:renameTerminal', {})
    targets.sendToPtyOwner('pty-2', 'runtime:terminalDriverChanged', {})
    targets.sendToBrowserPageOwner('page-2', 'runtime:browserDriverChanged', {})
    expect(targets.resolveWindowForTab('tab-2')).toBe(asBrowserWindow(main))
    expect(findWorkspaceForTab).not.toHaveBeenCalled()
    expect(findWorkspaceForPty).not.toHaveBeenCalled()
    expect(findWorkspaceForBrowserPage).not.toHaveBeenCalled()
    expect(sent.every((s) => s.winId === main.id)).toBe(true)

    // Once a non-main owner exists, lookups run and route to the secondary window.
    hasNonMain = true
    sent.length = 0
    targets.sendToTabOwner('tab-2', 'ui:renameTerminal', {})
    targets.sendToPtyOwner('pty-2', 'runtime:terminalDriverChanged', {})
    expect(findWorkspaceForTab).toHaveBeenCalledTimes(1)
    expect(findWorkspaceForPty).toHaveBeenCalledTimes(1)
    expect(sent.every((s) => s.winId === secondary.id)).toBe(true)
  })

  it('F6. live full-window predicate and plugin frame services remain active for secondary full windows after main closes', async () => {
    const main = makeWindow('main')
    const secondary = makeWindow('workspace', 'win-2')
    installPluginDesktopFrameServices(asBrowserWindow(main), {
      getSettings: () => asPluginRuntimeParam({}),
      updateSettings: () => asPluginRuntimeParam({})
    })

    // Close main while secondary stays open: watchers and plugin frame services must still see a live window.
    main.destroy()
    expect(hasLiveFullWindowOrFallback(main)).toBe(true)

    const services = getPluginDesktopFrameServices()!
    // saveFile calls callingWindow(scope) with the secondary full window's webContentsId; must not throw 'unavailable'.
    const saved = await services.saveFile(
      'plugin-a',
      { suggestedName: 'note.txt', data: new Uint8Array([1]) },
      asPluginRuntimeParam({
        callerWebContentsId: secondary.webContents.id,
        pluginName: 'Plugin A',
        signal: new AbortController().signal,
        assertActive: () => {},
        log: () => {}
      })
    )
    expect(saved).toBe(false)
    expect(electron.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(electron.showSaveDialog.mock.calls[0]?.[0]).toBe(secondary)

    // Once the secondary full window also closes, hasLiveFullWindowOrFallback returns false.
    secondary.destroy()
    expect(hasLiveFullWindowOrFallback(main)).toBe(false)
  })

  it('T3. ownership:select with tabId focuses the tab owner window and forwards tabId in ui:activateWorktree', async () => {
    const main = makeWindow('main')
    const tabWin = makeWindow('tab', 'tab-win-4')
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/ws1')
    setWindowOwnershipReader({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
      hasNonMainOwners: () => true,
      groups: {
        ownerOfTab: (workspace, tabId) =>
          workspace === ws && tabId === 'tab-popped' ? 'tab-win-4' : MAIN_WINDOW_KEY,
        ownerOfPty: () => undefined,
        ownerOfBrowserPage: () => MAIN_WINDOW_KEY
      }
    })
    const fakeRuntime = asRuntime({
      windowOwnership: {
        claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
        ownerOf: () => MAIN_WINDOW_KEY,
        isWindowClosing: () => false,
        waitForOwnershipSettled: () => Promise.resolve(),
        groups: { listOtherWindowTabs: () => [] }
      }
    })
    const ipc = installDesktopWindowOwnershipIpc({ runtime: fakeRuntime })
    try {
      const selectHandler = electron.ipcHandlers.get('ownership:select')!
      const result = await selectHandler(
        invokeEvent(main),
        { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo::/ws1' },
        { focus: true, tabId: 'tab-popped' }
      )
      expect(result).toEqual({ ok: true })
      expect(tabWin.webContents.sent).toContainEqual([
        'ui:activateWorktree',
        expect.objectContaining({
          worktreeId: 'repo::/ws1',
          tabId: 'tab-popped'
        })
      ])
      expect(main.webContents.sent).toEqual([])
    } finally {
      ipc.dispose()
    }
  })

  it('B4. ownership:botOpen queues before boot, forwards once ready, and routes popped-out chats to their tab window', async () => {
    const main = makeWindow('main')
    const botWin = makeWindow('bot', 'win-bot-2')
    const tabWin = makeWindow('tab', 'win-tab-3')
    const homeKey = folderWorkspaceKey('fw-bot')
    const homeId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)
    const poppedChatId = 'chat-popped'
    const poppedTabId = structuredAgentSessionTabId(poppedChatId)

    setWindowOwnershipReader({
      ownerOf: (ws) => (ws === homeId ? 'win-bot-2' : MAIN_WINDOW_KEY),
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: { [homeId]: 'win-bot-2' } }),
      hasNonMainOwners: () => true,
      groups: {
        ownerOfTab: (ws, tabId) =>
          ws === homeId && tabId === poppedTabId ? 'win-tab-3' : 'win-bot-2',
        ownerOfPty: () => undefined,
        ownerOfBrowserPage: () => 'win-bot-2'
      }
    })
    const fakeRuntime = asRuntime({
      windowOwnership: {
        claimsSnapshot: () => ({ claims: [], ownerByWorkspace: { [homeId]: 'win-bot-2' } }),
        ownerOf: (ws: WorkspaceIdentity) => (ws === homeId ? 'win-bot-2' : MAIN_WINDOW_KEY),
        isWindowClosing: () => false,
        waitForOwnershipSettled: () => Promise.resolve(),
        groups: { listOtherWindowTabs: () => [] }
      }
    })
    const ipc = installDesktopWindowOwnershipIpc({ runtime: fakeRuntime })
    try {
      const openBotHandler = electron.ipcHandlers.get('ownership:botOpen')!
      const consumeHandler = electron.ipcHandlers.get('ownership:consumePendingBotOpen')!

      // Malformed payload is rejected without touching any window.
      expect(await openBotHandler(invokeEvent(main), { bad: true })).toEqual({ ok: false })
      expect(botWin.webContents.sent).toEqual([])

      // Before botWin consumes pending opens, requests buffer in its pending slot and consume once.
      const itemReq = {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: homeKey,
        botId: 'bot-1',
        target: { kind: 'item', uid: 'item-7' }
      }
      expect(await openBotHandler(invokeEvent(main), itemReq)).toEqual({ ok: true })
      expect(botWin.webContents.sent).toEqual([])
      expect(consumeHandler(invokeEvent(botWin))).toEqual(itemReq)
      expect(consumeHandler(invokeEvent(botWin))).toBeNull()

      // Once botWin is ready, subsequent requests push directly over ownership:botOpen.
      const settingsReq = {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: homeKey,
        botId: 'bot-1',
        target: { kind: 'settings' }
      }
      expect(await openBotHandler(invokeEvent(main), settingsReq)).toEqual({ ok: true })
      expect(botWin.webContents.sent).toContainEqual(['ownership:botOpen', settingsReq])

      // A chat popped out into its own tab window routes to the tab window via ui:activateWorktree.
      const chatReq = {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: homeKey,
        botId: 'bot-1',
        target: { kind: 'chat', sessionId: poppedChatId }
      }
      expect(await openBotHandler(invokeEvent(main), chatReq)).toEqual({ ok: true })
      expect(tabWin.webContents.sent).toContainEqual([
        'ui:activateWorktree',
        expect.objectContaining({ worktreeId: homeKey, tabId: poppedTabId })
      ])

      // A popped-out chat carrying a draft/itemId also delivers ownership:botOpen to the tab window.
      expect(consumeHandler(invokeEvent(tabWin))).toBeNull()
      const draftChatReq = {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: homeKey,
        botId: 'bot-1',
        target: { kind: 'chat', sessionId: poppedChatId, draft: 'Help configure events' }
      }
      expect(await openBotHandler(invokeEvent(main), draftChatReq)).toEqual({ ok: true })
      expect(tabWin.webContents.sent).toContainEqual(['ownership:botOpen', draftChatReq])
    } finally {
      ipc.dispose()
    }
  })

  it.skipIf(!ORCA_LAYOUT_OWNER_IS_MAIN)(
    'ownership:get waits for claimsReady without blocking on slow worktree scans, then broadcasts expanded project ownership (N2/N4)',
    async () => {
      const { WindowOwnershipService } =
        await import('../../runtime/window-ownership/window-ownership')
      const { createNoopWindowOwnershipPorts } =
        await import('../../runtime/window-ownership/window-ownership-validation')
      const { WINDOW_OWNERSHIP_PAYLOAD_VERSION, projectIdentityOf } =
        await import('../../../shared/window-ownership/window-claims')
      const { wt } = await import('../../../shared/window-ownership/window-ownership.test-fixture')
      const main = makeWindow('main')
      const wsKey = 'repo-1::/ws/popout'
      let scannedRows: ReturnType<typeof wt>[] = []
      let resolveInitialRows!: () => void
      const initialRowsPromise = new Promise<void>((resolve) => {
        resolveInitialRows = resolve
      })
      const broadcasts: unknown[] = []
      const noopPorts = createNoopWindowOwnershipPorts()
      const ownership = new WindowOwnershipService({
        windows: {
          ...noopPorts.windows,
          broadcastChanged: (snapshot) => {
            broadcasts.push(snapshot)
          }
        },
        catalog: {
          ...noopPorts.catalog,
          getRestoreCatalogSnapshot: () => ({
            registeredProjects: new Set([projectIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-1')]),
            existingFolderWorkspaces: new Set()
          }),
          getMembershipInput: () => ({ rows: scannedRows }),
          waitForInitialRows: () => initialRowsPromise
        }
      })
      let resolveLoad!: (
        records: {
          windowKey: string
          kind: 'project'
          payload: {
            v: typeof WINDOW_OWNERSHIP_PAYLOAD_VERSION
            claims: [{ kind: 'project'; hostId: typeof LOCAL_EXECUTION_HOST_ID; repoId: string }]
            view: { activeWorkspace: null; activeRepoId: null }
          }
        }[]
      ) => void
      const loadPromise = new Promise<Parameters<typeof resolveLoad>[0]>((resolve) => {
        resolveLoad = resolve
      })
      const restoreRun = ownership.beginRestore(loadPromise)

      const ipc = installDesktopWindowOwnershipIpc({
        runtime: asRuntime({ windowOwnership: ownership })
      })
      try {
        const getHandler = electron.ipcHandlers.get('ownership:get')!
        const pendingSnapshot = getHandler(invokeEvent(main))
        resolveLoad([
          {
            windowKey: 'win-restored-project',
            kind: 'project',
            payload: {
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-1' }],
              view: { activeWorkspace: null, activeRepoId: null }
            }
          }
        ])
        // ownership:get resolves immediately once claims load — while waitForInitialRows is still pending!
        const earlySnapshot = await pendingSnapshot
        expect(earlySnapshot).toMatchObject({
          claims: [
            {
              windowKey: 'win-restored-project',
              claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-1' }]
            }
          ]
        })
        expect(broadcasts).toHaveLength(1)

        // Once initial worktree rows finish scanning, ready resolves and broadcasts expanded ownerByWorkspace.
        scannedRows = [wt(wsKey, 'repo-1', { hostId: LOCAL_EXECUTION_HOST_ID })]
        resolveInitialRows()
        await restoreRun
        expect(broadcasts).toHaveLength(2)
        expect(broadcasts[1]).toMatchObject({
          ownerByWorkspace: {
            [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsKey)]: 'win-restored-project'
          }
        })
      } finally {
        ipc.dispose()
      }
    }
  )
})
