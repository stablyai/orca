// Perf contracts for STA-27471 (#66958 page-load extra IPC + eager main-world bridge install,
// #67052 viewer attach/detach frame broadcast fan-out) and STA-27725 (#67517 / #65867 per-input
// subtree walks and first-tap ACK wait).
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContextBridge, IpcMainEvent, IpcRenderer, WebContents, WebFrameMain } from 'electron'
import {
  BROWSER_AGENT_LEAD_CHANNEL,
  BROWSER_AGENT_LEAD_QUERY_CHANNEL,
  BROWSER_PRINTS_HERE_CHANNEL
} from '../../../../shared/browser/guest-lifecycle/browser-system-dialogs'
import { STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

type IpcListener = (event: IpcMainEvent, ...args: unknown[]) => void
type FakeGuest = WebContents & EventEmitter
const ipcOnListeners = new Map<string, IpcListener[]>()
const guestsById = new Map<number, FakeGuest>()
const serverPageIds = new Set<number>()

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: IpcListener) => {
      const list = ipcOnListeners.get(channel) ?? []
      list.push(listener)
      ipcOnListeners.set(channel, list)
    },
    handle: () => {}
  },
  webContents: {
    fromId: (id: number) => guestsById.get(id) ?? null
  },
  webFrameMain: {
    fromId: () => null
  }
}))

vi.mock('../manager/browser-manager', () => ({
  browserManager: {
    isAgentLedGuest: () => false,
    isListedAsServerPage: (id: number) => serverPageIds.has(id),
    reportHeldPrint: () => {},
    setAgentLeadListener: () => {}
  }
}))

vi.mock('../../sessions/browser-session-frame-preloads', () => ({
  registerBrowserSessionFramePreload: () => true,
  unregisterBrowserSessionFramePreload: () => {}
}))

vi.mock('../../routing/guest-authority/browser-route-guest-popup-ownership', () => ({
  listBrowserRouteGuestPopups: () => [],
  resolveBrowserRouteGuestPopupOpener: () => null
}))

vi.mock('../../webauthn/browser-passkey-requests', () => ({
  cancelBrowserPasskeyRequests: () => {}
}))

const { listenForBrowserSystemDialogs } = await import('./browser-system-dialogs')
const { addBrowserClipboardViewer } = await import('../input/browser-streamed-clipboard-capture')
const { prepareViewerPointerClipboard, runWithViewerClipboardCapture } =
  await import('../input/browser-streamed-clipboard-rpc')
const { installStreamedBrowserClipboard } =
  await import('../../../../preload/browser/clipboard/browser-streamed-clipboard')

listenForBrowserSystemDialogs()

type FakeFrame = {
  url: string
  destroyed: boolean
  sent: { channel: string; args: unknown[] }[]
  isDestroyed: () => boolean
  send: (channel: string, ...args: unknown[]) => void
}

function makeFrame(url: string, destroyed = false): FakeFrame {
  const frame: FakeFrame = {
    url,
    destroyed,
    sent: [],
    isDestroyed: () => frame.destroyed,
    send: (channel, ...args) => {
      frame.sent.push({ channel, args })
    }
  }
  return frame
}

function makeGuest(id: number, frames: FakeFrame[]): FakeGuest {
  const mainFrame = Object.assign(frames[0], { framesInSubtree: frames })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies id, isDestroyed, mainFrame, and EventEmitter methods used by system dialog listeners.
  const guest = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    mainFrame
  }) as unknown as FakeGuest
  guestsById.set(id, guest)
  return guest
}

function queryFrame(guest: WebContents, frame: FakeFrame): { channel: string; value: unknown }[] {
  const replies: { channel: string; value: unknown }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies senderFrame fields read by BROWSER_AGENT_LEAD_QUERY_CHANNEL.
  const senderFrame = frame as unknown as WebFrameMain
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies sender, senderFrame, and reply used by BROWSER_AGENT_LEAD_QUERY_CHANNEL.
  const event = {
    sender: guest,
    senderFrame,
    reply: (channel: string, value: unknown) => {
      replies.push({ channel, value })
    }
  } as unknown as IpcMainEvent
  for (const listener of ipcOnListeners.get(BROWSER_AGENT_LEAD_QUERY_CHANNEL) ?? []) {
    listener(event)
  }
  return replies
}

function makePreloadIpc(
  onChannel?: (channel: string, cb: (event: unknown, next: unknown) => void) => void
): Pick<IpcRenderer, 'on' | 'invoke' | 'send'> {
  const ipc = {
    on: (channel: string, cb: (event: unknown, next: unknown) => void) => {
      onChannel?.(channel, cb)
      return ipc
    },
    invoke: async () => 'unhandled',
    send: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the subset of IpcRenderer methods used by installStreamedBrowserClipboard.
  return ipc as unknown as Pick<IpcRenderer, 'on' | 'invoke' | 'send'>
}

describe('streamed browser clipboard bridge overhead contract (STA-27471)', () => {
  afterEach(() => {
    for (const guest of guestsById.values()) {
      guest.emit('destroyed')
    }
    guestsById.clear()
    serverPageIds.clear()
  })

  it('sends 0 extra clipboard replies and performs 0 main-world bridge installs on unstreamed desktop and unviewed server page loads', () => {
    let desktopTotalReplies = 0
    let desktopClipboardReplies = 0
    let serverClipboardReplies = 0
    let executeInMainWorldCalls = 0

    const contextBridge: Pick<ContextBridge, 'executeInMainWorld'> = {
      executeInMainWorld: () => {
        executeInMainWorldCalls += 1
        return undefined
      }
    }
    const ipcRenderer = makePreloadIpc()

    const desktopFrames = [
      makeFrame('https://desktop.example/'),
      makeFrame('https://desktop.example/sub-1'),
      makeFrame('http://insecure.example/ad'),
      makeFrame('about:blank')
    ]
    const desktopGuest = makeGuest(2001, desktopFrames)
    for (const frame of desktopFrames) {
      const replies = queryFrame(desktopGuest, frame)
      desktopTotalReplies += replies.length
      desktopClipboardReplies += replies.filter(
        (r) => r.channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
      ).length
      expect(replies.map((r) => r.channel)).toEqual([
        BROWSER_AGENT_LEAD_CHANNEL,
        BROWSER_PRINTS_HERE_CHANNEL
      ])
      installStreamedBrowserClipboard(contextBridge, ipcRenderer)
    }

    serverPageIds.add(2002)
    const serverFrames = [
      makeFrame('https://server.example/'),
      makeFrame('https://server.example/sub-1')
    ]
    const serverGuest = makeGuest(2002, serverFrames)
    for (const frame of serverFrames) {
      serverClipboardReplies += queryFrame(serverGuest, frame).filter(
        (r) => r.channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
      ).length
      installStreamedBrowserClipboard(contextBridge, ipcRenderer)
    }

    expect({
      desktopTotalReplies,
      desktopClipboardReplies,
      serverClipboardReplies,
      executeInMainWorldCalls
    }).toEqual({
      desktopTotalReplies: 8,
      desktopClipboardReplies: 0,
      serverClipboardReplies: 0,
      executeInMainWorldCalls: 0
    })
  })

  it('sends 0 frame clipboard broadcasts on viewer attach/detach without capture input and disarms server pages after viewer detach', async () => {
    const hadWindow = 'window' in globalThis
    const prevWindow: unknown = Reflect.get(globalThis, 'window')
    try {
      const desktopFrames = [
        makeFrame('https://desktop.example/'),
        makeFrame('https://desktop.example/frame-1'),
        makeFrame('http://insecure.example/ad'),
        makeFrame('about:blank')
      ]
      const desktopGuest = makeGuest(3001, desktopFrames)
      for (const f of desktopFrames) {
        queryFrame(desktopGuest, f)
      }

      const stopDesktop = addBrowserClipboardViewer(desktopGuest.id, {
        pairedDeviceId: 'phone-1',
        write: () => {}
      })
      const desktopAttachSends = desktopFrames.reduce((sum, f) => sum + f.sent.length, 0)
      stopDesktop()
      const desktopDetachSends =
        desktopFrames.reduce((sum, f) => sum + f.sent.length, 0) - desktopAttachSends

      serverPageIds.add(3002)
      const serverMain = makeFrame('https://server.example/')
      const serverInsecure = makeFrame('http://insecure.example/ad')
      const serverGuest = makeGuest(3002, [serverMain, serverInsecure])
      queryFrame(serverGuest, serverMain)
      queryFrame(serverGuest, serverInsecure)

      let serverBridgeInstalls = 0
      let serverHandler: ((event: unknown, next: unknown) => void) | null = null
      installStreamedBrowserClipboard(
        {
          executeInMainWorld: () => {
            serverBridgeInstalls += 1
            return undefined
          }
        },
        makePreloadIpc((channel, cb) => {
          if (channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL) {
            serverHandler = cb
          }
        })
      )
      const origSend = serverMain.send
      serverMain.send = (channel, ...args) => {
        origSend(channel, ...args)
        if (channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL) {
          queueMicrotask(() => serverHandler?.({}, args[0]))
        }
      }

      const stopServerIdle = addBrowserClipboardViewer(serverGuest.id, {
        pairedDeviceId: 'phone-1',
        write: () => {}
      })
      const serverAttachSends = serverMain.sent.length + serverInsecure.sent.length
      stopServerIdle()
      const serverIdleDetachSends =
        serverMain.sent.length + serverInsecure.sent.length - serverAttachSends

      // Once a viewer clicks on the server page and then leaves, the server page disarms cleanly
      // so subsequent agent/navigation document loads return to 0 clipboard replies and 0 installs.
      Reflect.set(globalThis, 'window', { isSecureContext: true })
      const stopServerActive = addBrowserClipboardViewer(serverGuest.id, {
        pairedDeviceId: 'phone-2',
        write: () => {}
      })
      await runWithViewerClipboardCapture(serverGuest, true, async () => ({}))
      stopServerActive()
      const postDetachServerReplies = queryFrame(
        serverGuest,
        makeFrame('https://server.example/next-page')
      ).filter((r) => r.channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL).length

      expect({
        desktopAttachSends,
        desktopDetachSends,
        serverAttachSends,
        serverIdleDetachSends,
        serverBridgeInstalls,
        serverInsecureSends: serverInsecure.sent.length,
        postDetachServerReplies
      }).toEqual({
        desktopAttachSends: 0,
        desktopDetachSends: 0,
        serverAttachSends: 0,
        serverIdleDetachSends: 0,
        serverBridgeInstalls: 1,
        serverInsecureSends: 0,
        postDetachServerReplies: 0
      })
    } finally {
      if (hadWindow) {
        Reflect.set(globalThis, 'window', prevWindow)
      } else {
        Reflect.deleteProperty(globalThis, 'window')
      }
    }
  })

  it('dispatches first viewer input with 0 ms ACK wait and performs 0 subtree walks across 200 steady-state inputs on a 50-frame page (STA-27725)', async () => {
    let subtreeWalks = 0
    let frameChecks = 0
    const frames: FakeFrame[] = Array.from({ length: 50 }, (_, i) => {
      const f = makeFrame(i === 0 ? 'https://app.example/' : `https://app.example/frame-${i}`)
      const origIsDestroyed = f.isDestroyed
      f.isDestroyed = () => {
        frameChecks += 1
        return origIsDestroyed()
      }
      return f
    })
    const mainFrame = frames[0]
    Object.defineProperty(mainFrame, 'framesInSubtree', {
      get: () => {
        subtreeWalks += 1
        return frames
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies id, isDestroyed, mainFrame, and EventEmitter methods.
    const guest = Object.assign(new EventEmitter(), {
      id: 4001,
      isDestroyed: () => false,
      mainFrame
    }) as unknown as FakeGuest
    guestsById.set(guest.id, guest)
    for (const f of frames) {
      queryFrame(guest, f)
    }
    subtreeWalks = 0
    frameChecks = 0

    const stop = addBrowserClipboardViewer(guest.id, {
      pairedDeviceId: 'phone-1',
      write: () => {}
    })
    vi.useFakeTimers()
    try {
      // First tap must dispatch immediately without waiting for any frame ACK or 150 ms timer.
      let firstInputDispatchedBeforeTimer = false
      await runWithViewerClipboardCapture(guest, true, async () => {
        firstInputDispatchedBeforeTimer = true
        return { ok: true }
      })
      const firstWalks = subtreeWalks
      const firstFrameChecks = frameChecks
      const firstSends = frames.reduce((sum, f) => sum + f.sent.length, 0)

      // 100 down/up tap pairs (200 pointer inputs) + key capture on an already-armed 50-frame page.
      subtreeWalks = 0
      frameChecks = 0
      for (let i = 0; i < 100; i += 1) {
        prepareViewerPointerClipboard(guest, 'mousePressed', true, true)
        prepareViewerPointerClipboard(guest, 'mouseReleased', true, true)
      }
      await runWithViewerClipboardCapture(guest, true, async () => ({ pressed: 'Enter' }))

      // A new 51st frame loads while armed and enables via frame query without triggering walks.
      const lateFrame = makeFrame('https://app.example/frame-50')
      frames.push(lateFrame)
      const lateFrameReplies = queryFrame(guest, lateFrame).filter(
        (r) => r.channel === STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
      ).length
      prepareViewerPointerClipboard(guest, 'mousePressed', true, true)

      const steadySends = frames.reduce((sum, f) => sum + f.sent.length, 0) - firstSends
      expect({
        firstInputDispatchedBeforeTimer,
        firstWalks,
        firstFrameChecks,
        firstSends,
        steadySubtreeWalks: subtreeWalks,
        steadyFrameChecks: frameChecks,
        steadySends,
        lateFrameReplies
      }).toEqual({
        firstInputDispatchedBeforeTimer: true,
        firstWalks: 1,
        firstFrameChecks: 50,
        firstSends: 50,
        steadySubtreeWalks: 0,
        steadyFrameChecks: 0,
        steadySends: 0,
        lateFrameReplies: 1
      })
    } finally {
      vi.useRealTimers()
      stop()
    }
  })
})
