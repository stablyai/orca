import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import {
  appWindowByKey,
  registerAppWindow,
  resetAppWindowRegistryForTests
} from '../app-window-registry'

const state = vi.hoisted(
  (): {
    openMainWindowSpy: ReturnType<typeof vi.fn<() => Promise<boolean>>>
    openedWindows: Map<string, FakeWindow>
    movePtyCalls: { ptyId: string; windowKey: string | null }[]
  } => ({
    openMainWindowSpy: vi.fn(async () => true),
    openedWindows: new Map<string, FakeWindow>(),
    movePtyCalls: []
  })
)

class FakeWebContents extends EventEmitter {
  static nextId = 100
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  reload = vi.fn(() => {
    this.crashed = false
  })
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  minimized = false
  focusCalls = 0
  showCalls = 0
  destroyCalls = 0
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  isMinimized = (): boolean => this.minimized
  restore = (): void => {
    this.minimized = false
  }
  show = (): void => {
    this.showCalls += 1
  }
  showInactive = (): void => {
    this.showCalls += 1
  }
  focus = (): void => {
    this.focusCalls += 1
    this.focused = true
  }
  getNormalBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 })
  getBounds = () => ({ x: 0, y: 0, width: 1000, height: 700 })
  destroy = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyCalls += 1
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn()
  }
}))

vi.mock('../../ipc/pty/delivery/pty-window-holder', () => ({
  clearPtyWindowHolder: vi.fn(),
  movePtyToWindow: (ptyId: string, win: BrowserWindow | null) => {
    state.movePtyCalls.push({
      ptyId,
      windowKey: win
        ? appWindowByKey(MAIN_WINDOW_KEY)?.window === win
          ? MAIN_WINDOW_KEY
          : 'sec'
        : null
    })
    return true
  }
}))

vi.mock('../../menu/app-menu-rebuild-scheduler', () => ({
  scheduleRebuildAppMenu: vi.fn()
}))

vi.mock('../activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => false,
  showWindowWithoutStealingFocus: (win: FakeWindow) => win.showInactive()
}))

vi.mock('../window-list/app-window-list-coordinator', () => ({
  appWindowList: {
    setWindowPayload: vi.fn(),
    registerRestoreFilter: () => () => {},
    registerSecondaryWindowOpener: () => () => {},
    ui: {
      get: () => undefined,
      seed: vi.fn(),
      clear: vi.fn(),
      update: vi.fn()
    }
  }
}))

vi.mock('./desktop-window-ownership-ipc', () => ({
  installDesktopWindowOwnershipIpc: () => ({
    requestWindowRelease: async (_windowKey: string, req: { transferId: string }) => ({
      transferId: req.transferId,
      heldInput: {}
    }),
    dispose: vi.fn()
  })
}))

vi.mock('./desktop-window-rehydration-lifecycle', () => ({
  installDesktopWindowRehydrationLifecycle: () => ({ dispose: vi.fn() })
}))

vi.mock('../window-title-status', () => ({
  installWindowTitleStatusSync: () => ({ dispose: vi.fn() })
}))

vi.mock('./workspace-selection', () => ({
  openMainWindowIfAvailable: () => state.openMainWindowSpy()
}))

function asBrowserWindow(win: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeWindow
  return win as unknown as BrowserWindow
}

vi.mock('./secondary-full-window-opener', () => ({
  safeWindowBoundsOf: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
  seedAndResolveNewSecondaryWindowBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
  createSecondaryFullWindowOpener: () => (params: { kind: 'workspace'; windowKey: string }) => {
    const win = new FakeWindow()
    registerAppWindow(asBrowserWindow(win), {
      kind: params.kind,
      restore: 'window-list',
      windowKey: params.windowKey
    })
    state.openedWindows.set(params.windowKey, win)
    return asBrowserWindow(win)
  }
}))

import { installDesktopWindowOwnershipAdapter } from './desktop-window-ownership-adapter'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_1 = 'repo-a::/work/a1'
const ID_1 = workspaceIdentityOf(HOST, WS_1)

function createAdapterRig() {
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyListeners = new Set<(windowKey: string) => void>()
  const markReady = (windowKey: string): void => {
    readyWindows.add(windowKey)
    for (const listener of readyListeners) {
      listener(windowKey)
    }
  }
  const ownership = new WindowOwnershipService({
    catalog: {
      getMembershipInput: () => ({
        rows: [
          {
            id: WS_1,
            repoId: 'repo-a',
            hostId: HOST,
            path: '/work/a1',
            head: 'abc',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: false,
            displayName: WS_1,
            comment: '',
            linkedIssue: null,
            linkedLinearIssue: null,
            linkedPR: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0
          }
        ]
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: (_hostId, key) => ({ exists: key === WS_1, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })

  const runtime = {
    windowOwnership: ownership,
    hasLayoutSubscription: (windowKey: string) => readyWindows.has(windowKey),
    onLayoutSubscriptionReady: (listener: (windowKey: string) => void) => {
      readyListeners.add(listener)
      return () => readyListeners.delete(listener)
    },
    onBotsWritten: () => () => {},
    resolveWorkspaceIdentity: (id: string) => workspaceIdentityOf(HOST, id)
  }

  const adapter = installDesktopWindowOwnershipAdapter({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test rig supplies every runtime member the adapter uses
    runtime: runtime as never,
    nativeSettings: null,
    isQuitting: () => false
  })

  const mainWin = new FakeWindow()
  registerAppWindow(asBrowserWindow(mainWin), {
    kind: 'main',
    restore: 'window-list',
    windowKey: MAIN_WINDOW_KEY
  })

  const openClaimedWorkspaceWindow = async () => {
    const claimPromise = ownership.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    await vi.waitFor(() => expect(state.openedWindows.size).toBeGreaterThan(0))
    const [secKey, secWin] = [...state.openedWindows.entries()].at(-1)!
    markReady(secKey)
    const result = await claimPromise
    expect(result).toEqual({ ok: true, windowKey: secKey })
    return { secKey, secWin }
  }

  return { ownership, adapter, mainWin, readyWindows, markReady, openClaimedWorkspaceWindow }
}

describe('desktop window ownership adapter crashed secondary recovery (Row 88)', () => {
  let disposeAdapter: (() => void) | null = null

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    state.openedWindows.clear()
    state.movePtyCalls.length = 0
    state.openMainWindowSpy.mockReset()
    state.openMainWindowSpy.mockImplementation(async () => true)
  })

  afterEach(() => {
    disposeAdapter?.()
    disposeAdapter = null
    resetAppWindowRegistryForTests()
  })

  it('marks a crashed secondary window non-live, refuses Show Window on a dead page, and releases its claims back to main', async () => {
    const { ownership, adapter, openClaimedWorkspaceWindow } = createAdapterRig()
    disposeAdapter = adapter.dispose

    const { secKey, secWin } = await openClaimedWorkspaceWindow()
    expect(ownership.ownerOf(ID_1)).toBe(secKey)

    // Renderer crashes (isCrashed() becomes true) while the native window survives.
    secWin.focusCalls = 0
    secWin.webContents.crashed = true

    const listed = ownership.listWindows().windows.find((w) => w.windowKey === secKey)
    expect(listed?.live).toBe(false)

    // Show Window must not report success on a dead page; it releases claims back to a reachable window.
    const focused = await ownership.focusWindowOrReopenMain(secKey)
    expect(focused).toBe(false)
    expect(secWin.focusCalls).toBe(0)
    expect(ownership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(ownership.claimsSnapshot().claims).toEqual([])
    expect(secWin.isDestroyed()).toBe(true)
  })

  it('detects render-process-gone on a secondary window and releases claims back to a reachable window (reopening main if closed)', async () => {
    const { ownership, adapter, mainWin, readyWindows, markReady, openClaimedWorkspaceWindow } =
      createAdapterRig()
    disposeAdapter = adapter.dispose

    const { secKey, secWin } = await openClaimedWorkspaceWindow()
    expect(ownership.ownerOf(ID_1)).toBe(secKey)

    // Main is closed before the secondary renderer crashes.
    mainWin.destroy()
    readyWindows.delete(MAIN_WINDOW_KEY)
    state.openMainWindowSpy.mockImplementation(async () => {
      const reopenedMain = new FakeWindow()
      registerAppWindow(asBrowserWindow(reopenedMain), {
        kind: 'main',
        restore: 'window-list',
        windowKey: MAIN_WINDOW_KEY
      })
      markReady(MAIN_WINDOW_KEY)
      return true
    })

    // Secondary renderer process dies while its native window stays alive.
    secWin.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })

    await vi.waitFor(() => {
      expect(ownership.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
      expect(ownership.claimsSnapshot().claims).toEqual([])
      expect(secWin.isDestroyed()).toBe(true)
    })
    expect(state.openMainWindowSpy).toHaveBeenCalledTimes(1)
  })

  it('aborts crash recovery if the secondary window recovers (did-finish-load) while awaiting main', async () => {
    const { ownership, adapter, mainWin, readyWindows, markReady, openClaimedWorkspaceWindow } =
      createAdapterRig()
    disposeAdapter = adapter.dispose

    const { secKey, secWin } = await openClaimedWorkspaceWindow()
    expect(ownership.ownerOf(ID_1)).toBe(secKey)

    // Main is closed so crash recovery must await main reopening.
    mainWin.destroy()
    readyWindows.delete(MAIN_WINDOW_KEY)

    let resolveMainOpen!: (opened: boolean) => void
    state.openMainWindowSpy.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveMainOpen = resolve
        })
    )

    secWin.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    await vi.waitFor(() => expect(state.openMainWindowSpy).toHaveBeenCalledTimes(1))

    // Before main finishes opening, the secondary renderer finishes reloading and becomes live again.
    secWin.webContents.emit('did-finish-load')

    const reopenedMain = new FakeWindow()
    registerAppWindow(asBrowserWindow(reopenedMain), {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })
    markReady(MAIN_WINDOW_KEY)
    resolveMainOpen(true)

    await ownership.waitForOwnershipSettled()

    // Recovered secondary must NOT be released without flush or destroyed.
    expect(secWin.isDestroyed()).toBe(false)
    expect(ownership.ownerOf(ID_1)).toBe(secKey)
    expect(ownership.claimsSnapshot().claims.map((entry) => entry.windowKey)).toEqual([secKey])
  })

  it('aborts crash recovery if the secondary window was replaced by a different renderer before recovery runs', async () => {
    const { ownership, adapter, mainWin, readyWindows, markReady, openClaimedWorkspaceWindow } =
      createAdapterRig()
    disposeAdapter = adapter.dispose

    const { secKey, secWin } = await openClaimedWorkspaceWindow()
    mainWin.destroy()
    readyWindows.delete(MAIN_WINDOW_KEY)

    let resolveMainOpen!: (opened: boolean) => void
    state.openMainWindowSpy.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveMainOpen = resolve
        })
    )

    secWin.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    await vi.waitFor(() => expect(state.openMainWindowSpy).toHaveBeenCalledTimes(1))

    // Original crashed window is destroyed and a different renderer registers under the same windowKey.
    secWin.destroy()
    const replacementWin = new FakeWindow()
    replacementWin.webContents.crashed = false
    registerAppWindow(asBrowserWindow(replacementWin), {
      kind: 'workspace',
      restore: 'window-list',
      windowKey: secKey
    })

    const reopenedMain = new FakeWindow()
    registerAppWindow(asBrowserWindow(reopenedMain), {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })
    markReady(MAIN_WINDOW_KEY)
    resolveMainOpen(true)

    await ownership.waitForOwnershipSettled()

    expect(replacementWin.isDestroyed()).toBe(false)
  })
})
