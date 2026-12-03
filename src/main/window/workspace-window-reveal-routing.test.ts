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
import { setWindowOwnershipReader } from '../runtime/window-ownership/window-ownership-reader'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { registerAppWindow, resetAppWindowRegistryForTests } from './app-window-registry'
import { ownerWindow } from './app-window-routing'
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

describe('runtime terminal reveal routing and window lifecycle (M1 F3/F4)', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    setWindowOwnershipReader(null)
    setWorkspaceOwnerWindowResolver(null)
    disposeActivePtyWindowHolders()
  })

  afterEach(() => {
    for (const window of openWindows.splice(0)) {
      window.destroy()
    }
    setWorkspaceOwnerWindowResolver(null)
    setWindowOwnershipReader(null)
    disposeActivePtyWindowHolders()
    resetAppWindowRegistryForTests()
  })

  it('treats the installed O1 owner resolver as final: routes to owner and fails closed on null', async () => {
    const mainWin = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    const ownerWin = makeWindow(3, 303)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })
    const ownerEntry = registerAppWindow(asBrowserWindow(ownerWin), {
      kind: 'project',
      restore: 'window-list',
      windowKey: 'project-owner-key'
    })
    const holders = wireHolders(mainWin)

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    // Even if P3 currently points at popoutWin, O1's workspace owner wins and rejects forged replies.
    holders.movePty('pty-1', asDelivery(popoutWin), () => {})
    setWorkspaceOwnerWindowResolver((worktreeId) =>
      worktreeId === 'repo::/ws-c' ? ownerEntry : null
    )

    const revealPromise = runtime.activeNotifier!.revealTerminalSession!('repo::/ws-c', {
      ptyId: 'pty-1'
    })!
    expect(ownerWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
    expect(resolvePtyHolderWindow('pty-1')).toBe(ownerWin)

    ipcMain.emit(
      'terminal:tabCreateReply',
      { sender: popoutWin.webContents },
      { requestId: lastRevealRequestId(ownerWin), tabId: 'forged-from-popout' }
    )
    replyRevealFrom(ownerWin, 'tab-owner')
    await expect(revealPromise).resolves.toMatchObject({ tabId: 'tab-owner' })

    // When O1's owner resolver returns null (e.g. main closed), fail closed: never reveal in a pop-out.
    mainWin.destroy()
    await expect(
      runtime.activeNotifier!.revealTerminalSession!('repo::/ws-closed-owner', {
        ptyId: 'pty-1'
      })
    ).rejects.toThrow('runtime_unavailable')
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
  })

  it('pre-O1 fallback routes through P3 holder bridge and ignores replies from non-holding windows', async () => {
    const mainWin = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })
    const holders = wireHolders(mainWin)

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    runtime.registerPty('pty-existing', 'repo::/ws-b', null)
    holders.movePty('pty-existing', asDelivery(popoutWin), () => {})

    const revealPromise = runtime.activeNotifier!.revealTerminalSession!('repo::/ws-b', {
      ptyId: 'pty-new',
      tabId: 'tab-new',
      leafId: 'leaf-new'
    })!
    expect(popoutWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    expect(mainWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
    expect(resolvePtyHolderWindow('pty-new')).toBe(popoutWin)

    ipcMain.emit(
      'terminal:tabCreateReply',
      { sender: mainWin.webContents },
      { requestId: lastRevealRequestId(popoutWin), tabId: 'wrong-window' }
    )
    replyRevealFrom(popoutWin, 'tab-new')
    await expect(revealPromise).resolves.toMatchObject({ tabId: 'tab-new' })
  })

  it('re-creating the main window while a pop-out stays open does not duplicate secondary listeners', () => {
    const mainWin1 = makeWindow(1, 101)
    const popoutWin = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin1), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(popoutWin), { kind: 'workspace', restore: 'window-list' })

    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    const markReloadSpy = vi.spyOn(runtime, 'markRendererReloading')
    const markUnavailableSpy = vi.spyOn(runtime, 'markGraphUnavailable')

    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin1), runtime)
    const closedCountBefore = popoutWin.listenerCount('closed')
    const finishLoadCountBefore = popoutWin.webContents.listenerCount('did-finish-load')

    // Simulate macOS closing main while pop-out stays open, then re-creating main twice.
    mainWin1.destroy()
    expect(runtime.activeNotifier).not.toBeNull()

    const mainWin2 = makeWindow(3, 303)
    registerAppWindow(asBrowserWindow(mainWin2), { kind: 'main', restore: 'none' })
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin2), runtime)

    const mainWin3 = makeWindow(4, 404)
    mainWin2.destroy()
    registerAppWindow(asBrowserWindow(mainWin3), { kind: 'main', restore: 'none' })
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin3), runtime)

    expect(popoutWin.listenerCount('closed')).toBe(closedCountBefore)
    expect(popoutWin.webContents.listenerCount('did-finish-load')).toBe(finishLoadCountBefore)

    // Closing popout notifies runtime once; closing the final main window clears the notifier.
    popoutWin.destroy()
    expect(markUnavailableSpy.mock.calls.filter(([id]) => id === 2)).toHaveLength(1)
    expect(markReloadSpy).not.toHaveBeenCalled()
    expect(runtime.activeNotifier).not.toBeNull()

    mainWin3.destroy()
    expect(runtime.activeNotifier).toBeNull()
  })

  it('clears the runtime notifier when the sole main window closes so headless fallbacks fire, then restores it on reopen', async () => {
    const mainWin1 = makeWindow(1, 101)
    registerAppWindow(asBrowserWindow(mainWin1), { kind: 'main', restore: 'none' })
    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin1), runtime)
    expect(runtime.activeNotifier).not.toBeNull()

    mainWin1.destroy()
    expect(runtime.activeNotifier).toBeNull()
    await expect(
      runtime.applyAgentPaneActivity({ kind: 'read', paneKeys: ['pane-1'] })
    ).rejects.toThrow('agent_activity_needs_desktop_window')

    const mainWin2 = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin2), { kind: 'main', restore: 'none' })
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin2), runtime)
    expect(runtime.activeNotifier).not.toBeNull()
  })

  it('routes M1 reveal through WindowOwnershipReader when wired via ownerWindow', async () => {
    const mainWin = makeWindow(1, 101)
    const ownerWin = makeWindow(2, 202)
    registerAppWindow(asBrowserWindow(mainWin), { kind: 'main', restore: 'none' })
    registerAppWindow(asBrowserWindow(ownerWin), {
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'win-owner'
    })
    wireHolders(mainWin)
    const runtime = new RevealTestRuntime(partialRuntimeStore({}))
    registerRuntimeWindowLifecycle(asBrowserWindow(mainWin), runtime)

    const ownedIdentity = workspaceIdentityOf('local', 'repo::/ws-owned')
    setWindowOwnershipReader({
      ownerOf: (ws) => (ws === ownedIdentity ? 'win-owner' : 'main'),
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: { [ownedIdentity]: 'win-owner' } })
    })
    setWorkspaceOwnerWindowResolver((worktreeId) =>
      ownerWindow(runtime.resolveWorkspaceIdentity(worktreeId))
    )

    const revealPromise = runtime.activeNotifier!.revealTerminalSession!('repo::/ws-owned', {
      ptyId: 'pty-owned'
    })!
    expect(ownerWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(1)
    expect(mainWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
    replyRevealFrom(ownerWin, 'tab-owned')
    await expect(revealPromise).resolves.toMatchObject({ tabId: 'tab-owned' })

    // Closing the owner window fails closed even while main is still open.
    ownerWin.destroy()
    await expect(
      runtime.activeNotifier!.revealTerminalSession!('repo::/ws-owned', {
        ptyId: 'pty-owned'
      })
    ).rejects.toThrow('runtime_unavailable')
    expect(mainWin.sent.filter((entry) => entry.channel === 'ui:createTerminal')).toHaveLength(0)
  })
})
