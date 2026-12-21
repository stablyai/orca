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
  resolveWindowDropHighlight
} from './window-drop-highlight'

vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => null } }))

let nextWcId = 100

function addWindow(args: {
  windowKey: string
  kind: AppWindowKind
  bounds: { x: number; y: number; width: number; height: number }
  minimized?: boolean
}) {
  const sent: unknown[] = []
  let destroyed = false
  let crashed = false
  const webContents = Object.assign(new EventEmitter(), {
    id: nextWcId++,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    send: (ch: string, payload: unknown) => {
      if (ch === OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL) {
        sent.push(payload)
      }
    }
  })
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    isMinimized: () => args.minimized ?? false,
    isVisible: () => true,
    getBounds: () => args.bounds,
    closeNow: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      win.emit('closed')
      webContents.emit('destroyed')
    },
    crashRenderer: () => {
      crashed = true
      webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on the stub above
  const entry = registerAppWindow(win as unknown as BrowserWindow, {
    kind: args.kind,
    restore: 'window-list',
    windowKey: args.windowKey
  })
  return { entry, win, sent }
}

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_A: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/a' }
const WS_B: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/b' }
const WS_C: WorkspaceWindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: 'repo-a::/c' }
const WS_CHILD: WorkspaceWindowClaim = {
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

describe('window-drop-highlight', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    nextWcId = 100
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

    const childId = workspaceIdentityOf(HOST, WS_CHILD.workspaceKey)
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-ws', claims: [WS_B, WS_CHILD] },
        { windowKey: 'win-bot', claims: [BOT_B] },
        { windowKey: 'win-proj', claims: [PROJ_A] },
        {
          windowKey: 'win-tab',
          claims: [{ kind: 'group', hostId: HOST, workspaceKey: WS_A.workspaceKey, groupId: 'g1' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws',
        [childId]: 'win-ws',
        [workspaceIdentityOf(HOST, BOT_B.homeWorkspaceKey)]: 'win-bot'
      },
      releaseOwnerByWorkspace: { [childId]: 'win-proj' }
    }
    const resolve = (
      source: AppWindowEntry,
      x: number,
      items: readonly WindowDropHighlightItem[]
    ) =>
      resolveWindowDropHighlight({ source, x, y: 200, items, snapshot, isWindowLive: () => true })

    expect(resolve(main, 900, [{ claim: WS_A }])).toEqual({ windowKey: 'win-ws', state: 'allowed' })
    expect(resolve(main, 1700, [{ claim: WS_A }])).toEqual({
      windowKey: 'win-bot',
      state: 'refused'
    })
    expect(resolve(main, 2500, [{ claim: WS_A }])).toEqual({
      windowKey: 'win-proj',
      state: 'refused'
    })
    expect(resolve(main, 3300, [{ claim: WS_A }])).toEqual({
      windowKey: 'win-tab',
      state: 'refused'
    })
    expect(resolve(main, 1700, [{ claim: BOT_A }])).toEqual({
      windowKey: 'win-bot',
      state: 'allowed'
    })
    expect(resolve(main, 900, [{ claim: BOT_A }])).toEqual({
      windowKey: 'win-ws',
      state: 'refused'
    })

    expect(resolve(wsWin, 200, [{ claim: WS_B }])).toEqual({
      windowKey: MAIN_WINDOW_KEY,
      state: 'allowed'
    })
    expect(resolve(wsWin, 2500, [{ claim: WS_CHILD }])).toEqual({
      windowKey: 'win-proj',
      state: 'allowed'
    })

    const offlineBot: WindowDropHighlightItem = {
      claim: BOT_B,
      availability: { available: false, allowReleaseWhenUnavailable: true }
    }
    expect(resolve(botWin, 200, [offlineBot])).toEqual({
      windowKey: MAIN_WINDOW_KEY,
      state: 'allowed'
    })
    expect(resolve(botWin, 900, [offlineBot])).toEqual({ windowKey: 'win-ws', state: 'refused' })

    expect(resolve(main, 900, [{ claim: WS_A }, { claim: WS_C }])).toEqual({
      windowKey: 'win-ws',
      state: 'allowed'
    })
    expect(
      resolve(main, 900, [{ claim: WS_A }, { claim: WS_C, availability: { available: false } }])
    ).toEqual({ windowKey: 'win-ws', state: 'refused' })

    expect(resolve(main, 5000, [{ claim: WS_A }])).toBeNull()
    expect(resolve(main, 200, [{ claim: WS_A }])).toBeNull()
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
    const resolve = (x: number) =>
      resolveWindowDropHighlight({
        source: main,
        x,
        y: 200,
        items: [{ claim: WS_A }],
        snapshot,
        isWindowLive: () => true
      })

    expect(resolve(2200)).toBeNull()
    expect(resolve(900)).toBeNull()

    botWin.emit('focus')
    expect(resolve(900)).toEqual({ windowKey: 'win-bot', state: 'refused' })

    wsWin.emit('focus')
    expect(resolve(900)).toEqual({ windowKey: 'win-ws', state: 'allowed' })

    const { win: companion } = addWindow({
      windowKey: 'dashboard',
      kind: 'dashboard',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    companion.emit('focus')
    expect(resolve(900)).toBeNull()
  })

  it('deduplicates messages and clears on leave, cancel/drop, target close, source close, and source crash', () => {
    const { entry: main, win: mainWin } = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const { win: wsWin, sent: wsSent } = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const { win: botWin, sent: botSent } = addWindow({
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
      core: { currentClaimsSnapshot: () => snapshot, isWindowClosing: () => false }
    })

    try {
      coordinator.update(main, { x: 5000, y: 200, items: [{ claim: WS_A }] })
      expect(wsSent).toEqual([])
      expect(botSent).toEqual([])

      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      coordinator.update(main, { x: 950, y: 250, items: [{ claim: WS_A }] })
      expect(wsSent).toEqual(['allowed'])

      coordinator.update(main, { x: 1700, y: 200, items: [{ claim: WS_A }] })
      expect(wsSent).toEqual(['allowed', null])
      expect(botSent).toEqual(['refused'])

      coordinator.update(main, { x: 5000, y: 200, items: [{ claim: WS_A }] })
      expect(botSent).toEqual(['refused', null])

      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      coordinator.clearFromSender(wsWin.webContents.id)
      expect(wsSent.at(-1)).toBe('allowed')
      coordinator.clearFromSender(main.webContentsId)
      expect(wsSent.at(-1)).toBeNull()

      coordinator.update(main, { x: 1700, y: 200, items: [{ claim: WS_A }] })
      botWin.closeNow()
      coordinator.update(main, { x: 900, y: 200, items: [{ claim: WS_A }] })
      expect(wsSent.at(-1)).toBe('allowed')

      mainWin.crashRenderer()
      expect(wsSent.at(-1)).toBeNull()

      const { entry: secSource, win: secSourceWin } = addWindow({
        windowKey: 'win-sec-src',
        kind: 'workspace',
        bounds: { x: 0, y: 700, width: 800, height: 600 }
      })
      coordinator.update(secSource, { x: 900, y: 200, items: [{ claim: WS_C }] })
      expect(wsSent.at(-1)).toBe('refused')
      secSourceWin.closeNow()
      expect(wsSent.at(-1)).toBeNull()
    } finally {
      coordinator.dispose()
    }
  })
})
