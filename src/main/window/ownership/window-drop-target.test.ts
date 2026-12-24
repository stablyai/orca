import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AppWindowEntry, AppWindowKind, AppWindowTrust } from '../app-window-registry'

const { windows, focusRanks } = vi.hoisted(
  (): { windows: AppWindowEntry[]; focusRanks: Map<number, number> } => ({
    windows: [],
    focusRanks: new Map()
  })
)

vi.mock('../app-window-registry', () => ({
  appWindows: () => windows,
  appWindowFocusRank: (entry: Pick<AppWindowEntry, 'webContentsId'>) =>
    focusRanks.get(entry.webContentsId) ?? 0
}))

import { resolveWindowDropTarget } from './window-drop-target'

let nextWebContentsId = 1

function makeWindowEntry(args: {
  windowKey: string
  kind?: AppWindowKind
  trust?: AppWindowTrust
  bounds: { x: number; y: number; width: number; height: number }
  destroyed?: boolean
  minimized?: boolean
  visible?: boolean
  focusRank?: number
}): AppWindowEntry {
  const webContentsId = nextWebContentsId++
  if (args.focusRank !== undefined) {
    focusRanks.set(webContentsId, args.focusRank)
  }
  const win = {
    isDestroyed: () => args.destroyed ?? false,
    isMinimized: () => args.minimized ?? false,
    isVisible: () => args.visible ?? true,
    getBounds: () => args.bounds
  }
  return {
    windowKey: args.windowKey,
    kind: args.kind ?? 'workspace',
    trust: args.trust ?? 'full',
    restore: 'window-list',
    webContentsId,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drop target reads only the four BrowserWindow query methods above
    window: win as unknown as BrowserWindow
  }
}

describe('resolveWindowDropTarget', () => {
  beforeEach(() => {
    windows.length = 0
    focusRanks.clear()
    nextWebContentsId = 1
  })

  it('returns the unique matching full-trust window key and ignores source, minimized, destroyed, and hidden peers', () => {
    const source = makeWindowEntry({
      windowKey: 'win-source',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const minimized = makeWindowEntry({
      windowKey: 'win-minimized',
      bounds: { x: 800, y: 0, width: 800, height: 600 },
      minimized: true
    })
    const destroyed = makeWindowEntry({
      windowKey: 'win-destroyed',
      bounds: { x: 800, y: 0, width: 800, height: 600 },
      destroyed: true
    })
    const hidden = makeWindowEntry({
      windowKey: 'win-hidden',
      bounds: { x: 800, y: 0, width: 800, height: 600 },
      visible: false
    })
    const target = makeWindowEntry({
      windowKey: 'main',
      kind: 'main',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    windows.push(source, minimized, destroyed, hidden, target)

    expect(resolveWindowDropTarget(source, 950, 200)).toBe('main')
    // Point inside source only (no peer) resolves to empty desktop, not source.
    expect(resolveWindowDropTarget(source, 100, 100)).toBeNull()
    // Point outside every peer resolves to empty desktop (new window).
    expect(resolveWindowDropTarget(source, 2000, 200)).toBeNull()
  })

  it('cancels ambiguous drops over overlapping windows when focus order cannot decide', () => {
    const source = makeWindowEntry({
      windowKey: 'win-source',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const peerA = makeWindowEntry({
      windowKey: 'main',
      kind: 'main',
      bounds: { x: 700, y: 0, width: 800, height: 600 }
    })
    const peerB = makeWindowEntry({
      windowKey: 'win-peer-b',
      bounds: { x: 900, y: 100, width: 800, height: 600 }
    })
    windows.push(source, peerA, peerB)

    // Never focused -> cancel silently (source windowKey), never open a new window (null).
    expect(resolveWindowDropTarget(source, 1000, 300)).toBe('win-source')
    expect(resolveWindowDropTarget(source, 750, 300)).toBe('main')
    expect(resolveWindowDropTarget(source, 1600, 300)).toBe('win-peer-b')
  })

  it('picks the most recently focused window in an overlapping drop region', () => {
    const source = makeWindowEntry({
      windowKey: 'main',
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const frontBot = makeWindowEntry({
      windowKey: 'win-bot-front',
      kind: 'bot',
      bounds: { x: 830, y: 50, width: 800, height: 600 },
      focusRank: 5
    })
    const backBot = makeWindowEntry({
      windowKey: 'win-bot-back',
      kind: 'bot',
      bounds: { x: 840, y: 50, width: 800, height: 600 },
      focusRank: 2
    })
    windows.push(source, backBot, frontBot)

    expect(resolveWindowDropTarget(source, 879, 325)).toBe('win-bot-front')

    // Raising backBot flips the winner to backBot.
    focusRanks.set(backBot.webContentsId, 6)
    expect(resolveWindowDropTarget(source, 879, 325)).toBe('win-bot-back')

    // A companion window focused on top of a full window cancels silently rather than punching through.
    const companion = makeWindowEntry({
      windowKey: 'dashboard',
      kind: 'dashboard',
      trust: 'companion',
      bounds: { x: 820, y: 40, width: 800, height: 600 },
      focusRank: 9
    })
    windows.push(companion)
    expect(resolveWindowDropTarget(source, 879, 325)).toBe('main')
  })

  it('cancels drops whose only matching peer is not full-trust', () => {
    const source = makeWindowEntry({
      windowKey: 'win-source',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const companion = makeWindowEntry({
      windowKey: 'dashboard',
      kind: 'dashboard',
      trust: 'companion',
      bounds: { x: 900, y: 0, width: 600, height: 500 }
    })
    windows.push(source, companion)

    expect(resolveWindowDropTarget(source, 1000, 200)).toBe('win-source')
  })

  it('resolves a maximized peer window on a second display including Win32 border overhang and near-edge drops', () => {
    // Win32 maximized windows extend 8 px outside their display work area onto adjacent displays.
    const source = makeWindowEntry({
      windowKey: 'main',
      kind: 'main',
      bounds: { x: -8, y: -8, width: 1936, height: 1056 }
    })
    const peer = makeWindowEntry({
      windowKey: 'win-b',
      kind: 'workspace',
      bounds: { x: 1912, y: -8, width: 1936, height: 1056 }
    })
    windows.push(source, peer)

    // Near the shared monitor edge (12 px into display B) and inside display B both resolve to peer.
    expect(resolveWindowDropTarget(source, 1932, 300)).toBe('win-b')
    expect(resolveWindowDropTarget(source, 2600, 400)).toBe('win-b')
    // Empty display C resolves to null (open new window).
    expect(resolveWindowDropTarget(source, 4200, 400)).toBeNull()
  })

  it('rejects null source or non-finite coordinates', () => {
    const source = makeWindowEntry({
      windowKey: 'win-source',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(() => resolveWindowDropTarget(null, 100, 100)).toThrow('Invalid window drop')
    expect(() => resolveWindowDropTarget(source, Number.NaN, 100)).toThrow('Invalid window drop')
    expect(() => resolveWindowDropTarget(source, 100, Number.POSITIVE_INFINITY)).toThrow(
      'Invalid window drop'
    )
  })
})
