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
  type WindowDropHighlight,
  type WindowDropHighlightItem
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../app-window-registry'
import { throwLikeDestroyed } from './destroyed-window.test-fixture'
import type { FloatingRowOutcome } from '../../../shared/window-ownership/floating-drag-row-contract'
import { createWindowDropHighlightCoordinator } from './window-drop-highlight'
import { parseWindowDropHighlightRequest } from './window-drop-highlight-request'

vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => null } }))

let nextWcId = 100

function addWindow(args: {
  windowKey: string
  kind: AppWindowKind
  bounds: { x: number; y: number; width: number; height: number }
  minimized?: boolean
}) {
  const sent: unknown[] = []
  const labels: unknown[] = []
  const payloads: unknown[] = []
  let destroyed = false
  let crashed = false
  const webContents = Object.assign(new EventEmitter(), {
    id: nextWcId++,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    send: (ch: string, payload: (WindowDropHighlight & { label?: unknown }) | null) => {
      if (ch === OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL) {
        payloads.push(payload)
        sent.push(payload && payload.state)
        if (payload && 'label' in payload) {
          labels.push(payload.label)
        }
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
      throwLikeDestroyed(win)
      throwLikeDestroyed(webContents)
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
  return { entry, win, sent, labels, payloads }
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

  it('matches the move planner across allowed, refused, release, offline bot, multi-select, and snapshot changes', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const ws = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const bot = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 1600, y: 0, width: 800, height: 600 }
    })
    const proj = addWindow({
      windowKey: 'win-proj',
      kind: 'project',
      bounds: { x: 2400, y: 0, width: 800, height: 600 }
    })
    const tab = addWindow({
      windowKey: 'win-tab',
      kind: 'tab',
      bounds: { x: 3200, y: 0, width: 800, height: 600 }
    })

    const childId = workspaceIdentityOf(HOST, WS_CHILD.workspaceKey)
    let snapshot: WindowOwnershipSnapshot = {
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
    const closing = new Set<string>()
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        // Fresh object each call mirrors in-process WindowOwnershipState.claimsSnapshot().
        currentClaimsSnapshot: () => ({ ...snapshot }),
        isWindowClosing: (key) => closing.has(key),
        isTransferring: () => false
      }
    })
    const allTargets = [main, ws, bot, proj, tab]
    const activeStates = () =>
      Object.fromEntries(
        allTargets
          .filter((w) => w.sent.at(-1) !== undefined && w.sent.at(-1) !== null)
          .map((w) => [w.entry.windowKey, w.sent.at(-1)])
      )
    const probe = (source: typeof main, x: number, items: readonly WindowDropHighlightItem[]) => {
      coordinator.update(source.entry, { x, y: 200, detaches: true, items })
      return activeStates()
    }

    try {
      expect(probe(main, 900, [{ claim: WS_A }])).toEqual({ 'win-ws': 'allowed' })
      expect(probe(main, 1700, [{ claim: WS_A }])).toEqual({ 'win-bot': 'allowed' })
      expect(probe(main, 2500, [{ claim: WS_A }])).toEqual({ 'win-proj': 'refused' })
      expect(probe(main, 3300, [{ claim: WS_A }])).toEqual({ 'win-tab': 'refused' })
      expect(probe(main, 1700, [{ claim: BOT_A }])).toEqual({ 'win-bot': 'allowed' })
      expect(probe(main, 900, [{ claim: BOT_A }])).toEqual({ 'win-ws': 'allowed' })

      expect(probe(ws, 200, [{ claim: WS_B }])).toEqual({ [MAIN_WINDOW_KEY]: 'allowed' })
      expect(probe(ws, 2500, [{ claim: WS_CHILD }])).toEqual({ 'win-proj': 'allowed' })

      const offlineBot: WindowDropHighlightItem = {
        claim: BOT_B,
        availability: { available: false, allowReleaseWhenUnavailable: true }
      }
      expect(probe(bot, 200, [offlineBot])).toEqual({ [MAIN_WINDOW_KEY]: 'allowed' })
      expect(probe(bot, 900, [offlineBot])).toEqual({ 'win-ws': 'refused' })

      expect(probe(main, 900, [{ claim: WS_A }, { claim: WS_C }])).toEqual({ 'win-ws': 'allowed' })
      expect(
        probe(main, 900, [{ claim: WS_A }, { claim: WS_C, availability: { available: false } }])
      ).toEqual({ 'win-ws': 'refused' })

      // Empty space and source window highlight nothing.
      expect(probe(main, 5000, [{ claim: WS_A }])).toEqual({})
      expect(probe(main, 200, [{ claim: WS_A }])).toEqual({})

      // Same-target snapshot replacement flips allowed -> refused when ownership changes mid-hover.
      expect(probe(main, 900, [{ claim: WS_A }])).toEqual({ 'win-ws': 'allowed' })
      snapshot = {
        ...snapshot,
        ownerByWorkspace: {
          ...snapshot.ownerByWorkspace,
          [workspaceIdentityOf(HOST, WS_A.workspaceKey)]: 'win-ws'
        }
      }
      coordinator.claimsChanged()
      coordinator.update(main.entry, { x: 910, y: 200, detaches: true })
      expect(activeStates()).toEqual({ 'win-ws': 'refused' })

      // Target starting to close becomes refused; cancelling close restores allowed.
      snapshot = {
        ...snapshot,
        ownerByWorkspace: {
          [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws',
          [childId]: 'win-ws',
          [workspaceIdentityOf(HOST, BOT_B.homeWorkspaceKey)]: 'win-bot'
        }
      }
      coordinator.claimsChanged()
      coordinator.update(main.entry, { x: 920, y: 200, detaches: true })
      expect(activeStates()).toEqual({ 'win-ws': 'allowed' })
      closing.add('win-ws')
      coordinator.update(main.entry, { x: 930, y: 200, detaches: true })
      expect(activeStates()).toEqual({ 'win-ws': 'refused' })
      closing.delete('win-ws')
      coordinator.update(main.entry, { x: 940, y: 200, detaches: true })
      expect(activeStates()).toEqual({ 'win-ws': 'allowed' })
    } finally {
      coordinator.dispose()
    }
  })

  it('follows overlap focus-order, companion, and minimized window hit-test rules', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const ws = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const bot = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 820, y: 0, width: 800, height: 600 }
    })
    const min = addWindow({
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
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => snapshot,
        isWindowClosing: () => false,
        isTransferring: () => false
      }
    })

    try {
      coordinator.update(main.entry, { x: 2200, y: 200, detaches: true, items: [{ claim: WS_A }] })
      expect(min.sent).toEqual([])
      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      expect(ws.sent).toEqual([])
      expect(bot.sent).toEqual([])

      bot.win.emit('focus')
      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      expect(bot.sent).toEqual(['allowed'])

      ws.win.emit('focus')
      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      expect(bot.sent).toEqual(['allowed', null])
      expect(ws.sent).toEqual(['allowed'])

      const companion = addWindow({
        windowKey: 'dashboard',
        kind: 'dashboard',
        bounds: { x: 800, y: 0, width: 800, height: 600 }
      })
      companion.win.emit('focus')
      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      expect(ws.sent).toEqual(['allowed', null])
    } finally {
      coordinator.dispose()
    }
  })

  it('never names the dragged item to a window that holds a shared bot', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const target = addWindow({
      windowKey: 'win-shared',
      kind: 'bot',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({
          claims: [
            {
              windowKey: 'win-shared',
              claims: [BOT_B, { ...BOT_A, hostId: 'runtime:shared-bot-SHAREID' }]
            }
          ],
          ownerByWorkspace: {}
        }),
        isWindowClosing: () => false,
        isTransferring: () => false
      }
    })
    const label = { kind: 'name', name: 'Release Notes' } as const
    coordinator.update(main.entry, {
      x: 900,
      y: 200,
      detaches: true,
      items: [{ claim: BOT_A }],
      label
    })
    expect(target.sent).toEqual(['allowed'])
    expect(target.labels).toEqual([])
    coordinator.dispose()
  })

  it('stops naming the dragged item once the target window gets a shared bot', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const target = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    let claims: WindowOwnershipSnapshot['claims'] = [{ windowKey: 'win-bot', claims: [BOT_B] }]
    let shown = false
    let onShownChanged = (): void => {}
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({ claims, ownerByWorkspace: {} }),
        isWindowClosing: () => false,
        isTransferring: () => false
      },
      floatingRow: {
        isShownFor: () => shown,
        setOutcome: () => {},
        onShownChanged: (listener) => {
          onShownChanged = listener
          return () => {}
        }
      }
    })
    const shared = { ...BOT_A, hostId: 'runtime:shared-bot-SHAREID' } as const
    const label = { kind: 'name', name: 'Release Notes' } as const
    coordinator.update(main.entry, {
      x: 900,
      y: 200,
      detaches: true,
      items: [{ claim: BOT_A }],
      label
    })
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed', label })

    claims = [{ windowKey: 'win-bot', claims: [BOT_B, shared] }]
    coordinator.claimsChanged()
    coordinator.update(main.entry, { x: 901, y: 200, detaches: true })
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed' })

    claims = [{ windowKey: 'win-bot', claims: [BOT_B] }]
    coordinator.claimsChanged()
    shown = true
    coordinator.update(main.entry, {
      x: 902,
      y: 200,
      detaches: true,
      items: [{ claim: BOT_A }],
      label
    })
    claims = [{ windowKey: 'win-bot', claims: [BOT_B, shared] }]
    shown = false
    onShownChanged()
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed' })
    coordinator.dispose()
  })

  it('outlines a tab only where it can go, and refuses it everywhere else', () => {
    const at = (windowKey: string, kind: AppWindowKind, column: number) =>
      addWindow({ windowKey, kind, bounds: { x: column * 800, y: 0, width: 800, height: 600 } })
    const main = at(MAIN_WINDOW_KEY, 'main', 0)
    const own = at('win-own', 'workspace', 1)
    const tabs = at('win-tabs', 'tab', 2)
    const other = at('win-other', 'workspace', 3)
    const closing = new Set<string>()
    const moving = new Set<string>()
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({
          claims: [
            { windowKey: 'win-own', claims: [WS_A] },
            { windowKey: 'win-tabs', claims: [{ ...WS_A, kind: 'group', groupId: 'g1' }] },
            { windowKey: 'win-other', claims: [WS_B] }
          ],
          ownerByWorkspace: {
            [workspaceIdentityOf(HOST, WS_A.workspaceKey)]: 'win-own',
            [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-other'
          }
        }),
        isWindowClosing: (key) => closing.has(key),
        isTransferring: (ws) => moving.has(ws)
      }
    })
    const label = { kind: 'name', name: 'Terminal 1' } as const
    const over = (source: typeof main, column: number, canMoveToNewWindow: boolean) => {
      const items = { hostId: HOST, workspaceKey: WS_A.workspaceKey, canMoveToNewWindow }
      const request = parseWindowDropHighlightRequest({
        x: column * 800 + 100,
        y: 200,
        detaches: true,
        items,
        label
      })
      if (request) {
        coordinator.update(source.entry, request)
      }
      return [main, own, tabs, other].map((window) => window.sent.at(-1) ?? null)
    }
    expect(over(own, 2, true)).toEqual([null, null, 'allowed', null])
    expect(over(tabs, 1, false)).toEqual([null, 'allowed', null, null])
    expect(over(own, 3, true)).toEqual([null, null, null, 'refused'])
    expect(over(own, 0, true)).toEqual(['refused', null, null, null])
    expect(over(tabs, 3, false)).toEqual([null, null, null, 'refused'])
    // Main refuses a second move of a workspace while one runs, wherever the tab is let go.
    moving.add(workspaceIdentityOf(HOST, WS_A.workspaceKey))
    expect(over(own, 2, true)).toEqual([null, null, 'refused', null])
    expect(over(own, 3, true)).toEqual([null, null, null, 'refused'])
    expect(tabs.payloads.at(-2)).toEqual({ state: 'refused' })
    moving.clear()
    closing.add('win-own')
    expect(over(tabs, 1, true)).toEqual([null, 'refused', null, null])
    expect([own, tabs, other, main].map(({ labels }) => labels)).toEqual([[label], [label], [], []])
    coordinator.dispose()
  })

  it('deduplicates messages and clears on leave, cancel/drop, target close, source close, and source crash', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const ws = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    const proj = addWindow({
      windowKey: 'win-proj',
      kind: 'project',
      bounds: { x: 1600, y: 0, width: 800, height: 600 }
    })
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        { windowKey: 'win-ws', claims: [WS_B] },
        { windowKey: 'win-proj', claims: [PROJ_A] }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws'
      }
    }
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => snapshot,
        isWindowClosing: () => false,
        isTransferring: () => false
      }
    })

    try {
      const label = { kind: 'name', name: 'Release Notes' } as const
      coordinator.update(main.entry, {
        x: 5000,
        y: 200,
        detaches: true,
        items: [{ claim: WS_A }],
        label
      })
      expect(ws.sent).toEqual([])
      expect(proj.sent).toEqual([])

      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      coordinator.update(main.entry, { x: 950, y: 250, detaches: true })
      expect(ws.sent).toEqual(['allowed'])

      coordinator.update(main.entry, { x: 1700, y: 200, detaches: true })
      expect(ws.sent).toEqual(['allowed', null])
      expect(proj.sent).toEqual(['refused'])
      // Only the window that accepts the drop learns what is dragged.
      expect(ws.labels).toEqual([label])
      expect(proj.labels).toEqual([])

      coordinator.update(main.entry, { x: 5000, y: 200, detaches: true })
      expect(proj.sent).toEqual(['refused', null])

      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      coordinator.clearFromSender(ws.win.webContents.id)
      expect(ws.sent.at(-1)).toBe('allowed')
      coordinator.clearFromSender(main.entry.webContentsId)
      expect(ws.sent.at(-1)).toBeNull()

      coordinator.update(main.entry, { x: 1700, y: 200, detaches: true, items: [{ claim: WS_A }] })
      proj.win.closeNow()
      coordinator.update(main.entry, { x: 900, y: 200, detaches: true })
      expect(ws.sent.at(-1)).toBe('allowed')

      main.win.crashRenderer()
      expect(ws.sent.at(-1)).toBeNull()

      const secSource = addWindow({
        windowKey: 'win-sec-src',
        kind: 'workspace',
        bounds: { x: 0, y: 700, width: 800, height: 600 }
      })
      coordinator.update(secSource.entry, {
        x: 900,
        y: 200,
        detaches: true,
        items: [{ claim: WS_C }]
      })
      expect(ws.sent.at(-1)).toBe('refused')
      secSource.win.closeNow()
      expect(ws.sent.at(-1)).toBeNull()
    } finally {
      coordinator.dispose()
    }
  })

  it('names a tab to no window that stopped taking it while the floating copy was shown', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const tabs = addWindow({
      windowKey: 'win-tabs',
      kind: 'tab',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    let owner = MAIN_WINDOW_KEY
    let shown = true
    let onShownChanged = (): void => {}
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({
          claims: [{ windowKey: 'win-tabs', claims: [{ ...WS_A, kind: 'group', groupId: 'g1' }] }],
          ownerByWorkspace: { [workspaceIdentityOf(HOST, WS_A.workspaceKey)]: owner }
        }),
        isWindowClosing: () => false,
        isTransferring: () => false
      },
      floatingRow: {
        isShownFor: () => shown,
        setOutcome: () => {},
        onShownChanged: (listener) => {
          onShownChanged = listener
          return () => {}
        }
      }
    })
    const items = {
      hostId: HOST,
      workspaceKey: WS_A.workspaceKey,
      canMoveToNewWindow: true
    } as const
    const label = { kind: 'name', name: 'Terminal 1' } as const
    coordinator.update(tabs.entry, { x: 100, y: 200, detaches: true, items, label })
    owner = 'win-elsewhere'
    shown = false
    onShownChanged()
    expect(main.payloads).toEqual([{ state: 'allowed', rowShown: true }, { state: 'refused' }])
    coordinator.dispose()
  })

  it('leaves only the outline to the target while the dragged row is visible', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const ws = addWindow({
      windowKey: 'win-ws',
      kind: 'workspace',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    let shown = false
    let onShownChanged = (): void => {}
    const outcomes: FloatingRowOutcome[] = []
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({
          claims: [{ windowKey: 'win-ws', claims: [WS_B] }],
          ownerByWorkspace: { [workspaceIdentityOf(HOST, WS_B.workspaceKey)]: 'win-ws' }
        }),
        isWindowClosing: () => false,
        isTransferring: () => false
      },
      floatingRow: {
        isShownFor: () => shown,
        setOutcome: (_id, outcome) => outcomes.push(outcome),
        onShownChanged: (listener) => {
          onShownChanged = listener
          return () => {}
        }
      }
    })
    try {
      const label = { kind: 'name', name: 'Release Notes' } as const
      coordinator.update(main.entry, {
        x: 900,
        y: 200,
        detaches: true,
        items: [{ claim: WS_A }],
        label
      })
      expect(ws.payloads.at(-1)).toEqual({ state: 'allowed', label })
      shown = true
      onShownChanged()
      expect(ws.payloads.at(-1)).toEqual({ state: 'allowed', rowShown: true })
      shown = false
      onShownChanged()
      expect(ws.payloads.at(-1)).toEqual({ state: 'allowed', label })

      shown = true
      coordinator.update(main.entry, {
        x: 900,
        y: 200,
        detaches: true,
        items: [{ claim: BOT_A, availability: { available: false } }],
        label
      })
      expect(ws.payloads.at(-1)).toEqual({ state: 'refused', rowShown: true })
      expect(outcomes.at(-1)).toBe('refused')
      const onDesktop = (item: WindowDropHighlightItem | null, detaches: boolean) => {
        const at = { x: 5000, y: 200, detaches }
        coordinator.update(main.entry, { ...at, items: item ? [item] : [] })
        return outcomes.at(-1)
      }
      expect(onDesktop({ claim: WS_A }, true)).toBe('moves')
      expect(onDesktop({ claim: WS_A }, false)).toBe('returns')
      expect(onDesktop({ claim: WS_B }, true)).toBe('refused')
      expect(onDesktop(null, true)).toBe('refused')
      coordinator.update(ws.entry, { x: 5000, y: 200, detaches: true, items: [{ claim: WS_B }] })
      expect(outcomes.at(-1)).toBe('refused')
    } finally {
      coordinator.dispose()
    }
  })
})
