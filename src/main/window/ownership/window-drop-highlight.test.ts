import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type BotWindowClaim,
  type ProjectWindowClaim,
  type WindowOwnershipSnapshot,
  type WorkspaceWindowClaim
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  type WindowDropHighlightItem
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowEntry,
  type AppWindowKind
} from '../app-window-registry'
import {
  createWindowDropHighlightCoordinator,
  parseWindowDropHighlightRequest,
  resolveWindowDropHighlight
} from './window-drop-highlight'

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null }
}))

class FakeWebContents extends EventEmitter {
  static nextId = 100
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  minimized = false
  visible = true
  bounds: { x: number; y: number; width: number; height: number }

  constructor(bounds: { x: number; y: number; width: number; height: number }) {
    super()
    this.bounds = bounds
  }

  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  isMinimized = (): boolean => this.minimized
  isVisible = (): boolean => this.visible
  getBounds = () => this.bounds

  closeNow = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }

  crashRenderer = (): void => {
    this.webContents.crashed = true
    this.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  }
}

function addWindow(args: {
  windowKey: string
  kind: AppWindowKind
  bounds: { x: number; y: number; width: number; height: number }
  minimized?: boolean
  visible?: boolean
  focused?: boolean
}): { entry: AppWindowEntry; win: FakeWindow } {
  const win = new FakeWindow(args.bounds)
  win.minimized = args.minimized ?? false
  win.visible = args.visible ?? true
  win.focused = args.focused ?? false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeWindow
  const entry = registerAppWindow(win as unknown as BrowserWindow, {
    kind: args.kind,
    restore: 'window-list',
    windowKey: args.windowKey
  })
  return { entry, win }
}

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_A: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/a' }
const WS_B: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/b' }
const WS_C: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/c' }
const WS_PROJ_CHILD: WorkspaceWindowClaim = {
  kind: 'workspace',
  hostId: HOST,
  workspaceKey: 'repo-p::/child'
}
const BOT_A: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey: 'folder:bot-a',
  botId: 'bot-a'
}
const BOT_B: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey: 'folder:bot-b',
  botId: 'bot-b'
}
const PROJ_A: ProjectWindowClaim = { kind: 'project', hostId: HOST, repoId: 'repo-p' }

function highlightPayloads(win: FakeWindow): unknown[] {
  return win.webContents.sent
    .filter((entry) => entry.channel === OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL)
    .map((entry) => entry.payload)
}

describe('window-drop-highlight', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    FakeWebContents.nextId = 100
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
  })

  it('matches the move planner for allowed, refused, release, offline bot, and multi-select cases', () => {
    const { entry: main } = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const { entry: wsWin } = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const { entry: botWin } = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 1600, y: 0, width: 800, height: 600 }
    })
    addWindow({
      windowKey: 'win-proj',
      kind: 'project',
      bounds: { x: 2400, y: 0, width: 800, height: 600 }
    })
    addWindow({
      windowKey: 'win-tab',
      kind: 'tab',
      bounds: { x: 3200, y: 0, width: 800, height: 600 }
    })

    const wsChildId = workspaceIdentityOf(HOST, WS_PROJ_CHILD.workspaceKey)
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-ws', claims: [WS_B, WS_PROJ_CHILD] },
        { windowKey: 'win-bot', claims: [BOT_B] },
        { windowKey: 'win-proj', claims: [PROJ_A] },
        {
          windowKey: 'win-tab',
          claims: [{ kind: 'group', hostId: HOST, workspaceKey: WS_A.workspaceKey, groupId: 'g1' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws',
        [wsChildId]: 'win-ws',
        [workspaceIdentityOf(HOST, BOT_B.homeWorkspaceKey)]: 'win-bot'
      },
      releaseOwnerByWorkspace: {
        [wsChildId]: 'win-proj'
      }
    }
    const isWindowLive = () => true

    // Workspace from main over workspace window -> allowed; over bot/project/tab window -> refused.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'allowed' })
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 1700,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-bot', state: 'refused' })
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 2500,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-proj', state: 'refused' })
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 3300,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-tab', state: 'refused' })

    // Bot from main over bot window -> allowed; over workspace window -> refused.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 1700,
        y: 200,
        items: [{ claim: BOT_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-bot', state: 'allowed' })
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: BOT_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'refused' })

    // Releases back to main and parent project window -> allowed.
    expect(
      resolveWindowDropHighlight({
        source: wsWin,
        x: 200,
        y: 200,
        items: [{ claim: WS_B }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: MAIN_WINDOW_KEY, state: 'allowed' })
    expect(
      resolveWindowDropHighlight({
        source: wsWin,
        x: 2500,
        y: 200,
        items: [{ claim: WS_PROJ_CHILD }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-proj', state: 'allowed' })

    // Offline bot can release to main, but cannot claim into another window.
    const offlineBot: WindowDropHighlightItem = {
      claim: BOT_B,
      availability: { available: false, allowReleaseWhenUnavailable: true }
    }
    expect(
      resolveWindowDropHighlight({
        source: botWin,
        x: 200,
        y: 200,
        items: [offlineBot],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: MAIN_WINDOW_KEY, state: 'allowed' })
    expect(
      resolveWindowDropHighlight({
        source: botWin,
        x: 900,
        y: 200,
        items: [offlineBot],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'refused' })

    // Multi-select: all allowed -> allowed; one unavailable/refused item -> refused.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }, { claim: WS_C }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'allowed' })
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }, { claim: WS_C, availability: { available: false } }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'refused' })

    // Empty space and source window show nothing.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 5000,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toBeNull()
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 200,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toBeNull()
  })

  it('follows overlap focus-order, companion, and minimized window hit-test rules', () => {
    const { entry: main } = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const { win: wsWin } = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const { win: botWin } = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 820, y: 0, width: 800, height: 600 }
    })
    addWindow({
      windowKey: 'win-min',
      kind: 'workspace',
      bounds: { x: 2000, y: 0, width: 800, height: 600 },
      minimized: true
    })

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-ws', claims: [WS_B] },
        { windowKey: 'win-bot', claims: [BOT_B] },
        { windowKey: 'win-min', claims: [WS_C] }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws',
        [workspaceIdentityOf(HOST, BOT_B.homeWorkspaceKey)]: 'win-bot',
        [workspaceIdentityOf(HOST, WS_C.workspaceKey)]: 'win-min'
      }
    }
    const isWindowLive = () => true

    // Minimized window is never highlighted.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 2200,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toBeNull()

    // Ambiguous overlap (never focused) shows nothing.
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toBeNull()

    // Focusing bot window makes it win the overlap -> refused for workspace.
    botWin.emit('focus')
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-bot', state: 'refused' })

    // Focusing workspace window flips the overlap winner -> allowed.
    wsWin.emit('focus')
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toEqual({ windowKey: 'win-ws', state: 'allowed' })

    // A focused companion window on top suppresses highlighting rather than punching through.
    const { win: companion } = addWindow({
      windowKey: 'dashboard',
      kind: 'dashboard',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    companion.emit('focus')
    expect(
      resolveWindowDropHighlight({
        source: main,
        x: 900,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive
      })
    ).toBeNull()
  })

  it('deduplicates messages and clears on leave, cancel/drop, target close, source close, and source crash', () => {
    const { entry: main, win: mainWin } = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const { win: wsWin } = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const { win: botWin } = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 1600, y: 0, width: 800, height: 600 }
    })
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-ws', claims: [WS_B] },
        { windowKey: 'win-bot', claims: [BOT_B] }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws',
        [workspaceIdentityOf(HOST, BOT_B.homeWorkspaceKey)]: 'win-bot'
      }
    }
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => snapshot,
        isWindowClosing: () => false
      }
    })

    try {
      // Hovering empty space while idle sends no IPC.
      coordinator.update(main, { x: 5000, y: 200, items: [{ claim: WS_A }] })
      expect(highlightPayloads(wsWin)).toEqual([])
      expect(highlightPayloads(botWin)).toEqual([])

      // Repeated hover over same target + state messages target once.
      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      coordinator.update(main, { x: 950, y: 250, items: [{ claim: WS_A }] })
      expect(highlightPayloads(wsWin)).toEqual(['allowed'])

      // Moving directly to another window clears old target and highlights new target.
      coordinator.update(main, { x: 1700, y: 200, items: [{ claim: WS_A }] })
      expect(highlightPayloads(wsWin)).toEqual(['allowed', null])
      expect(highlightPayloads(botWin)).toEqual(['refused'])

      // Leaving window (empty space) clears target.
      coordinator.update(main, { x: 5000, y: 200, items: [{ claim: WS_A }] })
      expect(highlightPayloads(botWin)).toEqual(['refused', null])

      // Drop / Escape / cancel clears active target; unrelated sender clear is ignored.
      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      coordinator.clearFromSender(wsWin.webContents.id)
      expect(highlightPayloads(wsWin)).toEqual(['allowed', null, 'allowed'])
      coordinator.clearFromSender(main.webContentsId)
      expect(highlightPayloads(wsWin)).toEqual(['allowed', null, 'allowed', null])

      // Target closing mid-drag clears internal state without stuck highlights.
      coordinator.update(main, { x: 1700, y: 200, items: [{ claim: WS_A }] })
      expect(highlightPayloads(botWin)).toEqual(['refused', null, 'refused'])
      botWin.closeNow()
      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      expect(highlightPayloads(wsWin)).toEqual(['allowed', null, 'allowed', null, 'allowed'])

      // Source crashing mid-drag immediately clears the highlighted target window.
      mainWin.crashRenderer()
      expect(highlightPayloads(wsWin)).toEqual(['allowed', null, 'allowed', null, 'allowed', null])

      // Source closing mid-drag immediately clears the highlighted target window.
      const { entry: secSource, win: secSourceWin } = addWindow({
        windowKey: 'win-sec-src',
        kind: 'workspace',
        bounds: { x: 0, y: 700, width: 800, height: 600 }
      })
      coordinator.update(secSource, { x: 900, y: 200, items: [{ claim: WS_C }] })
      expect(highlightPayloads(wsWin).at(-1)).toBe('refused')
      secSourceWin.closeNow()
      expect(highlightPayloads(wsWin).at(-1)).toBeNull()
    } finally {
      coordinator.dispose()
    }
  })

  it('rejects malformed requests and group claims in parseWindowDropHighlightRequest', () => {
    expect(parseWindowDropHighlightRequest(null)).toBeNull()
    expect(parseWindowDropHighlightRequest({ x: Number.NaN, y: 0, items: [] })).toBeNull()
    expect(
      parseWindowDropHighlightRequest({
        x: 10,
        y: 20,
        items: [{ claim: { kind: 'group', hostId: HOST, workspaceKey: 'w', groupId: 'g' } }]
      })
    ).toBeNull()
    expect(
      parseWindowDropHighlightRequest({
        x: 10,
        y: 20,
        items: [{ claim: WS_A, availability: { available: false, isBotHome: true } }]
      })
    ).toEqual({
      x: 10,
      y: 20,
      items: [{ claim: WS_A, availability: { available: false, isBotHome: true } }]
    })
  })
})
