// Owner rule: no person's action may change the focused tab or window on anyone else's computer.
// Through the real admission, dispatcher, runtime, browser command targets and screencast path:
// a viewer opens unmounted host browser tabs of every kind (http(s), localhost, file://,
// chat-scratch HTML, PDF), and the host's focused tab, active tab, window and tab list stay unchanged.
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../runtime/construction/runtime-desktop-surface'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import { AgentBrowserBridge } from '../../browser/agent-browser/agent-browser-bridge'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { watchBrowserMainWindowReadiness } from '../../browser/guest-lifecycle/browser-main-window-readiness'
import { resolveTabRegistrationWaiters } from '../../browser/guest-lifecycle/browser-tab-registration-wait'
import { ownersSide } from './teammate-browser-pages.test-support'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { OTHER, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

const webContentsById = new Map<number, Electron.WebContents>()

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    BrowserWindow: {
      fromWebContents: () => null,
      getAllWindows: () => []
    },
    WebContentsView: class {},
    ipcMain: new Emitter(),
    app: {
      getPath: () => tmpdir(),
      getAppPath: () => process.cwd(),
      getVersion: () => '0.0.0-test',
      isPackaged: false
    },
    clipboard: { writeText: vi.fn(), readText: () => '' },
    shell: { openExternal: vi.fn() },
    Menu: { buildFromTemplate: vi.fn() },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    session: {
      fromPartition: () => ({
        cookies: { get: async () => [], set: async () => {}, remove: async () => {} }
      })
    },
    webContents: {
      fromId: (id: number) => webContentsById.get(id) ?? null,
      getAllWebContents: () => [...webContentsById.values()]
    }
  }
})

withTeamSharingOn()

const TINY_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9
]).toString('base64')

const MATRIX_TABS = [
  {
    kind: 'http(s)',
    browserPageId: 'host-page-https',
    unifiedTabId: 'tab-host-https',
    title: 'Docs',
    url: 'https://example.com/docs'
  },
  {
    kind: 'localhost',
    browserPageId: 'host-page-localhost',
    unifiedTabId: 'tab-host-localhost',
    title: 'Local Dev',
    url: 'http://localhost:3000/app'
  },
  {
    kind: 'file://',
    browserPageId: 'host-page-file',
    unifiedTabId: 'tab-host-file',
    title: 'Local HTML',
    url: 'file:///Users/owner/notes/index.html'
  },
  {
    kind: 'chat-scratch HTML',
    browserPageId: 'host-page-scratch',
    unifiedTabId: 'tab-host-scratch',
    title: 'Bot Reach Map',
    url: 'file:///Users/owner/Library/Application%20Support/orca/chat-scratch/0123456789abcdef0123456789abcdef/bot-reach-map.html'
  },
  {
    kind: 'PDF',
    browserPageId: 'host-page-pdf',
    unifiedTabId: 'tab-host-pdf',
    title: 'Architecture PDF',
    url: 'file:///Users/owner/Library/Application%20Support/orca/chat-scratch/0123456789abcdef0123456789abcdef/architecture.pdf'
  }
] as const

const tempDirs: string[] = []

afterEach(async () => {
  browserManager.unregisterAll()
  webContentsById.clear()
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function createFakeHostGuest(id: number, url: string, title: string): Electron.WebContents {
  const emitter = new EventEmitter()
  const dbgEmitter = new EventEmitter()
  let attached = false
  let nextSessionId = 0
  let destroyed = false
  const dbg = Object.assign(dbgEmitter, {
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    isAttached: () => attached,
    sendCommand: async (method: string, _params?: Record<string, unknown>, sessionId?: string) => {
      if (method === 'Target.getTargetInfo') {
        return { targetInfo: { targetId: `target-${id}` } }
      }
      if (method === 'Target.attachToTarget') {
        nextSessionId += 1
        return { sessionId: `lane-${id}-${nextSessionId}` }
      }
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'main' } } }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { executionContextId: 7 }
      }
      if (method === 'Page.startScreencast') {
        queueMicrotask(() => {
          if (!destroyed) {
            dbgEmitter.emit(
              'message',
              {},
              'Page.screencastFrame',
              {
                data: TINY_JPEG_BASE64,
                sessionId: 1,
                metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: 1, offsetTop: 0 }
              },
              sessionId
            )
          }
        })
        return {}
      }
      if (method === 'Page.captureScreenshot') {
        return { data: TINY_JPEG_BASE64 }
      }
      return {}
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-in implements every WebContents method browserManager and startBrowserScreencast call.
  return Object.assign(emitter, {
    id,
    debugger: dbg,
    session: { id: 'default' },
    getType: () => 'webview',
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    isOffscreen: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    getURL: () => url,
    getTitle: () => title,
    getZoomFactor: () => 1,
    setZoomFactor: () => {},
    setAudioMuted: () => {},
    setBackgroundThrottling: () => {},
    send: () => {},
    getOwnerBrowserWindow: () => null,
    destroy: () => {
      destroyed = true
    }
  }) as unknown as Electron.WebContents
}

function createFakeMainWindow() {
  const ipc = new EventEmitter()
  const wc = Object.assign(new EventEmitter(), { ipc })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: watchBrowserMainWindowReadiness reads only isDestroyed and webContents.ipc/on.
  const win = {
    isDestroyed: () => false,
    webContents: wc
  } as unknown as Electron.BrowserWindow
  return { win, emitReady: () => ipc.emit('browser:tabRequestsReady') }
}

const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional(), message: z.string().optional() }).optional()
})

const TabShowResult = z.object({
  tab: z.looseObject({
    browserPageId: z.string(),
    url: z.string()
  })
})

it('streams unmounted host browser tabs of every kind for a viewer without changing the host window, focused tab, active tab or tab list', async () => {
  setRuntimeBrowserCommandsFactory((host) => new RuntimeBrowserCommands(host), {
    clientHosting: true
  })
  const r = await rig()
  const bridge = new AgentBrowserBridge(browserManager)
  // AgentBrowserBridgeState.getWebContents uses CJS require('electron'), which bypasses vi.mock in Bun.
  bridge['getWebContents'] = (id: number) => webContentsById.get(id) ?? null
  r.runtime.setAgentBrowserBridge(bridge)

  const fakeMain = createFakeMainWindow()
  watchBrowserMainWindowReadiness(fakeMain.win)
  fakeMain.emitReady()
  r.runtime['authoritativeWindowId'] = 1

  // Seed the owner's active terminal tab first, then add 5 unmounted host browser tabs to the tab bar.
  startTerminalsOnTheHost(r)
  await openTerminal(r, 'owner-desk')
  await chatTabCommandsSettled()
  const existingSnapshot = await r.runtime.listMobileSessionTabs(r.workspace)
  expect(existingSnapshot.activeTabId).toBeTruthy()

  r.runtime['mobileSessionTabsByWorktree'].set(r.workspace, {
    ...existingSnapshot,
    // Mark as a desktop renderer-published snapshot so unmounted browser tabs stay in the host tab bar.
    publicationEpoch: 'renderer:1',
    tabs: [
      ...existingSnapshot.tabs,
      ...MATRIX_TABS.map((entry) => ({
        id: entry.unifiedTabId,
        type: 'browser' as const,
        title: entry.title,
        url: entry.url,
        browserPageId: entry.browserPageId,
        browserWorkspaceId: 'default-browser-ws',
        isActive: false,
        loading: false,
        canGoBack: false,
        canGoForward: false
      }))
    ],
    browserPageInventory: MATRIX_TABS.map((entry) => ({
      browserPageId: entry.browserPageId,
      browserWorkspaceId: 'default-browser-ws',
      title: entry.title,
      url: entry.url,
      loadError: null,
      certificateFailure: null,
      profileId: 'default'
    }))
  })

  // Confirm all 5 start unmounted (not registered in browserManager -> loaded: false).
  for (const entry of MATRIX_TABS) {
    expect(bridge.getRegisteredPageWebContentsId(entry.browserPageId)).toBeUndefined()
  }
  const initialList = z
    .object({
      tabs: z.array(z.looseObject({ browserPageId: z.string(), loaded: z.boolean().optional() }))
    })
    .parse(await r.call('owner-desk', 'browser.tabList', { worktree: `id:${r.workspace}` }))
  for (const entry of MATRIX_TABS) {
    expect(initialList.tabs.find((t) => t.browserPageId === entry.browserPageId)?.loaded).toBe(
      false
    )
  }

  // Install the owner window probe and simulate hidden webview mount when browser:activateView arrives.
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
  const probeSurface = getRuntimeDesktopSurface()
  const activatedPages: string[] = []
  let nextGuestId = 4100
  const tabByPageId = new Map<string, (typeof MATRIX_TABS)[number]>(
    MATRIX_TABS.map((entry) => [entry.browserPageId, entry])
  )
  const ActivateViewPayload = z.object({
    browserPageId: z.string().optional(),
    worktreeId: z.string().optional()
  })
  setRuntimeDesktopSurface({
    ...probeSurface,
    sendToWindow: (windowId, channel, payload) => {
      const sent = probeSurface.sendToWindow(windowId, channel, payload)
      if (channel === 'browser:activateView') {
        const parsedPayload = ActivateViewPayload.safeParse(payload)
        const browserPageId = parsedPayload.success ? parsedPayload.data.browserPageId : undefined
        const worktreeId = parsedPayload.success ? parsedPayload.data.worktreeId : undefined
        const entry = browserPageId ? tabByPageId.get(browserPageId) : undefined
        if (entry) {
          activatedPages.push(entry.browserPageId)
          if (browserManager.getGuestWebContentsId(entry.browserPageId) == null) {
            const guestId = nextGuestId++
            const guest = createFakeHostGuest(guestId, entry.url, entry.title)
            webContentsById.set(guestId, guest)
            browserManager['policyAttachedGuestIds'].add(guestId)
            const registered = browserManager.registerGuest({
              browserPageId: entry.browserPageId,
              worktreeId: worktreeId ?? r.workspace,
              sessionProfileId: 'default',
              webContentsId: guestId,
              rendererWebContentsId: 1
            })
            expect(registered, `registerGuest for ${entry.kind}`).toBe(true)
            resolveTabRegistrationWaiters(entry.browserPageId, worktreeId ?? r.workspace)
          }
        }
      }
      return sent
    }
  })

  // Connect a teammate viewer signed in to the owner's workspace view (~owner) through the real RPC server.
  const serverDir = mkdtempSync(join(tmpdir(), 'teammate-unmounted-host-tabs-'))
  tempDirs.push(serverDir)
  const devices = r.runtime.botShareDevices
  const server = new OrcaRuntimeRpcServer({ runtime: r.runtime, userDataPath: serverDir })
  server['loadPairingIdentity']()
  r.runtime.botShareDevices = devices
  const row = await server.getBotShareDevices()!.add({
    ...OTHER,
    scope: 'runtime',
    devicePublicKeyB64: Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handleWebSocketMessage reads only these fields of AuthenticatedMobileSocket.
  const socket = {
    connectionId: `socket-${row.deviceId}`,
    device: {
      deviceId: row.deviceId,
      scope: 'runtime',
      clientId: row.deviceId,
      callerFingerprint: 'other',
      credentialRevision: 0,
      botShare: OTHER,
      teammateView: { accountId: OWNER_VIEW_ACCOUNT }
    },
    transcriptHashB64: null,
    clientCapabilities: remoteRuntimeClientCapabilities([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      BOTS_SHARE_WORKSPACES_CAPABILITY
    ]),
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket

  const viewKey = personWorkspaceKey({
    folderWorkspaceId: r.runtime.bots.list()[0]!.folderWorkspaceId,
    botId: TEAMMATE.botId,
    accountId: OWNER_VIEW_ACCOUNT
  })
  const viewWorktree = `id:${viewKey}`

  const callView = async (method: string, params: unknown) => {
    const replies: unknown[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({ id: `${method}-${randomUUID()}`, method, params }),
      (reply: string) => void replies.push(JSON.parse(reply)),
      () => true,
      undefined,
      undefined,
      null,
      socket
    )
    return Response.parse(replies.at(-1))
  }

  try {
    const hostActiveBefore = (await r.runtime.listMobileSessionTabs(r.workspace)).activeTabId
    const hostTabsBefore = JSON.stringify((await r.runtime.listMobileSessionTabs(r.workspace)).tabs)
    const ownerStateBefore = await probe.ownerState()
    const ownersSideBefore = await ownersSide(r)

    for (const entry of MATRIX_TABS) {
      // 1. Viewer opens the unmounted host tab via browser.screencast first (while loaded: false)
      //    through the real WebSocket + peer-view rewrite + admission + screencast path.
      const events: unknown[] = []
      const binaryFrames: Uint8Array[] = []
      const streamWs = new EventEmitter()
      const streamDone = server['handleWebSocketMessage'](
        JSON.stringify({
          id: `stream-${entry.browserPageId}`,
          method: 'browser.screencast',
          params: {
            worktree: viewWorktree,
            page: entry.browserPageId,
            format: 'jpeg',
            viewportWidth: 800,
            viewportHeight: 600
          }
        }),
        (reply: string) => void events.push(JSON.parse(reply)),
        (bytes: Uint8Array) => {
          binaryFrames.push(bytes)
          return true
        },
        undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registerWebSocketDispatchAbort reads only once/off on close.
        streamWs as never,
        null,
        socket
      )

      await vi.waitFor(
        () => {
          expect(events, `screencast ready for ${entry.kind}`).toContainEqual(
            expect.objectContaining({
              ok: true,
              result: expect.objectContaining({
                type: 'ready',
                browserPageId: entry.browserPageId
              })
            })
          )
          expect(binaryFrames.length, `binary frame for ${entry.kind}`).toBeGreaterThan(0)
        },
        { timeout: 3000 }
      )
      streamWs.emit('close')
      await streamDone

      // 2. Viewer reads the tab metadata via browser.tabShow through the real RPC server admission.
      const shown = await callView('browser.tabShow', {
        worktree: viewWorktree,
        page: entry.browserPageId
      })
      expect(shown, `browser.tabShow for ${entry.kind}`).toMatchObject({ ok: true })
      const parsed = TabShowResult.parse(shown.result)
      expect(parsed.tab.browserPageId).toBe(entry.browserPageId)
      expect(parsed.tab.url).toBe(entry.url)
    }

    // All 5 unmounted host tabs were woken hidden via browser:activateView.
    expect(activatedPages).toEqual(MATRIX_TABS.map((entry) => entry.browserPageId))

    // Owner rule: no person's action changed the host's focused tab, active tab, window or tab list.
    const forbiddenHostMoves = new Set([
      'sendToWindow:browser:pane-focus',
      'sendToRenderers:browser:pane-focus',
      'activateWorktree',
      'focusTerminal',
      'focusEditorTab',
      'openFile',
      'openDiff',
      'revealTerminalSession'
    ])
    expect(probe.relays.filter((relay) => forbiddenHostMoves.has(relay.name))).toEqual([])
    expect((await r.runtime.listMobileSessionTabs(r.workspace)).activeTabId).toBe(hostActiveBefore)
    expect(JSON.stringify((await r.runtime.listMobileSessionTabs(r.workspace)).tabs)).toBe(
      hostTabsBefore
    )
    expect(await probe.ownerState()).toBe(ownerStateBefore)
    expect(await ownersSide(r)).toBe(ownersSideBefore)
  } finally {
    probe.close()
    r.runtime.setAgentBrowserBridge(null)
  }
})
