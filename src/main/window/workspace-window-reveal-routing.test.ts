import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain, type BrowserWindow } from 'electron'
import {
  PtyWindowHolderRegistry,
  disposeActivePtyWindowHolders,
  resolvePtyHolderWindow,
  setActivePtyWindowHolderBridges
} from '../ipc/pty/delivery/pty-window-holder'
import type { PtyRendererDelivery } from '../ipc/pty/session'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerAppWindow, resetAppWindowRegistryForTests } from './app-window-registry'
import { registerRuntimeWindowLifecycle } from './runtime-window-lifecycle'
import { setWorkspaceOwnerWindowResolver } from './workspace-window-owner'

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    ipcMain: new Emitter(),
    BrowserWindow: { getFocusedWindow: () => null }
  }
})

type FakeWindow = EventEmitter & {
  id: number
  isDestroyed: () => boolean
  isFocused: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  sent: { channel: string; payload: { requestId?: string } }[]
  destroy: () => void
  webContents: EventEmitter & {
    id: number
    isDestroyed: () => boolean
    send: (channel: string, payload?: unknown) => void
    getURL: () => string
    isLoadingMainFrame: () => boolean
    mainFrame: object
  }
}

const openWindows: FakeWindow[] = []

class RevealTestRuntime extends OrcaRuntimeService {
  get activeNotifier() {
    return this.notifier
  }
}

function asBrowserWindow(window: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle and registry read only id, events, isDestroyed/focus/visibility, and these webContents members.
  return window as unknown as BrowserWindow
}

function asDelivery(window: FakeWindow): PtyRendererDelivery {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements the full PtyRendererDelivery surface (id, isDestroyed/focus/visibility/minimized, webContents send/listeners).
  return window as unknown as PtyRendererDelivery
}

function makeWindow(id: number, webContentsId: number): FakeWindow {
  let destroyed = false
  const sent: { channel: string; payload: { requestId?: string } }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    id: webContentsId,
    isDestroyed: () => destroyed,
    send: (channel: string, payload?: unknown) => {
      sent.push({
        channel,
        payload:
          payload && typeof payload === 'object' && 'requestId' in payload
            ? { requestId: String(payload.requestId) }
            : {}
      })
    },
    getURL: () => 'file:///index.html',
    isLoadingMainFrame: () => false,
    mainFrame: {}
  })
  const window = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    sent,
    destroy: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      webContents.emit('destroyed')
      window.emit('closed')
    },
    webContents
  })
  openWindows.push(window)
  return window
}

function wireHolders(defaultWindow: FakeWindow): PtyWindowHolderRegistry {
  const holders = new PtyWindowHolderRegistry(asDelivery(defaultWindow))
  setActivePtyWindowHolderBridges({
    resolveHolderWindow: (ptyId) => holders.resolveLiveWindow(ptyId),
    movePtyToWindow: (ptyId, target) => holders.movePty(ptyId, target, () => {}),
    clearHolder: (ptyId) => holders.clearHolder(ptyId),
    setDefaultWindow: (win) => {
      holders.setDefaultWindow(win)
    },
    dispose: () => holders.dispose()
  })
  return holders
}

function lastRevealRequestId(window: FakeWindow): string {
  const call = window.sent.findLast((entry) => entry.channel === 'ui:createTerminal')
  expect(call?.payload.requestId).toBeDefined()
  return call!.payload.requestId!
}

function replyRevealFrom(window: FakeWindow, tabId = 'tab-revealed'): void {
  ipcMain.emit(
    'terminal:tabCreateReply',
    { sender: window.webContents },
    { requestId: lastRevealRequestId(window), tabId }
  )
}

describe('runtime terminal reveal routing across N windows', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    setWorkspaceOwnerWindowResolver(null)
    disposeActivePtyWindowHolders()
  })

  afterEach(() => {
    for (const window of openWindows.splice(0)) {
      window.destroy()
    }
    setWorkspaceOwnerWindowResolver(null)
    disposeActivePtyWindowHolders()
    resetAppWindowRegistryForTests()
  })

  it('reveals a newly created terminal in the window holding its workspace via P3 holder bridge and binds the new PTY there', async () => {
    const mainWin = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })
    const holders = wireHolders(mainWin)

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    // Workspace B already has an existing PTY held by popoutWin in P3.
    runtime.registerPty('pty-existing', 'repo::/ws-b', null)
    holders.movePty('pty-existing', asDelivery(popoutWin), () => {})

    // terminal.create spawns a brand-new PTY in repo::/ws-b and asks notifier.revealTerminalSession.
    const revealPromise = runtime.activeNotifier!.revealTerminalSession!('repo::/ws-b', {
      ptyId: 'pty-new',
      tabId: 'tab-new',
      leafId: 'leaf-new'
    })!

    expect(mainWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    // Newly created PTY is now bound to popoutWin in P3 so its output and input route there too.
    expect(resolvePtyHolderWindow('pty-new')).toBe(popoutWin)

    // A forged/wrong-window reply from mainWin is ignored; only popoutWin settles the reveal.
    ipcMain.emit(
      'terminal:tabCreateReply',
      { sender: mainWin.webContents },
      { requestId: lastRevealRequestId(popoutWin), tabId: 'wrong-window' }
    )
    replyRevealFrom(popoutWin, 'tab-new')
    await expect(revealPromise).resolves.toMatchObject({ tabId: 'tab-new' })
  })

  it('prefers the O1 workspace owner resolver over P3 fallback when supplied', async () => {
    const mainWin = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    const ownerWin = makeWindow(3, 303)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })
    registerAppWindow(asBrowserWindow(ownerWin), { kind: 'project', restore: 'window-list' })
    const holders = wireHolders(mainWin)

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    // Even if P3 currently points at popoutWin, O1's workspace owner wins.
    holders.movePty('pty-1', asDelivery(popoutWin), () => {})
    setWorkspaceOwnerWindowResolver((worktreeId) =>
      worktreeId === 'repo::/ws-c' ? asDelivery(ownerWin) : null
    )

    const revealPromise = runtime.activeNotifier!.revealTerminalSession!('repo::/ws-c', {
      ptyId: 'pty-1'
    })!

    expect(ownerWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
    expect(resolvePtyHolderWindow('pty-1')).toBe(ownerWin)

    replyRevealFrom(ownerWin, 'tab-owner')
    await expect(revealPromise).resolves.toMatchObject({ tabId: 'tab-owner' })
  })

  it('reveals in a window reporting viewByWorkspace when no PTY exists yet, and survives main window closing', async () => {
    const mainWin = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })
    wireHolders(mainWin)

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    await runtime.syncWindowGraph(1, { tabs: [], leaves: [], rendererGeneration: 'gen-1' })
    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      viewByWorkspace: { 'repo::/empty-ws': { activeGroupId: 'group-2' } }
    })

    const revealEmpty = runtime.activeNotifier!.revealTerminalSession!('repo::/empty-ws', {
      ptyId: 'pty-first'
    })!
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    replyRevealFrom(popoutWin, 'tab-first')
    await expect(revealEmpty).resolves.toMatchObject({ tabId: 'tab-first' })

    // Main closes while popoutWin remains open: notifier stays alive and reveals into popoutWin.
    mainWin.destroy()
    expect(runtime.activeNotifier).not.toBeNull()
    const revealAfterMainClosed = runtime.activeNotifier!.revealTerminalSession!(
      'repo::/other-ws',
      {
        ptyId: 'pty-after-close'
      }
    )!
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(2)
    replyRevealFrom(popoutWin, 'tab-after-close')
    await expect(revealAfterMainClosed).resolves.toMatchObject({ tabId: 'tab-after-close' })

    // Closing the last full window releases the notifier.
    popoutWin.destroy()
    expect(runtime.activeNotifier).toBeNull()
  })
})
