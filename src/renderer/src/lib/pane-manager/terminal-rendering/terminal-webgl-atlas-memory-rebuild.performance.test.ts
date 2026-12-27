import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import type * as AtlasMemoryRebuild from './terminal-webgl-atlas-memory-rebuild'

// Guards #43465: atlas-memory rebuilds need PTY output into the grown atlas, wait for it and user input to pause, stay ≥60 s apart and only touch that atlas's panes.
const QUIET = 2_000
const INTERVAL = 60_000
const MAC_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron'
const LARGE_PAGE = { width: 4096 }

const rebuilds: ManagedPaneInternal[][] = []
const reattached: ManagedPaneInternal[][] = []
const visibleContainers = new Set<unknown>()
const visibilityScans = { count: 0 }
vi.mock('../pane-manager-registry', () => ({
  isElementInVisiblePaneManager: (element: unknown) => {
    visibilityScans.count++
    return visibleContainers.has(element)
  }
}))

type AtlasModule = typeof AtlasMemoryRebuild

type FakeAtlas = { readonly pages: unknown[]; clears: number; clearTexture: () => void }
const newAtlas = (): FakeAtlas => {
  const atlas = {
    pages: [],
    clears: 0,
    clearTexture: () => {
      atlas.clears++
    }
  }
  return atlas
}

function fakePane(
  atlasModule: AtlasModule,
  atlas: FakeAtlas,
  visible = true,
  displayed = true,
  covered = false
) {
  const terminal = { modes: { synchronizedOutputMode: false } }
  const container = {
    getClientRects: () => (displayed ? [{}] : []),
    querySelector: () => (covered ? {} : null)
  }
  if (visible) {
    visibleContainers.add(container)
  }
  const renderer = { _charAtlas: atlas }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the module reads only terminal modes, container rects, chat cover and the addon's atlas identity, all supplied here.
  const pane = {
    terminal,
    container,
    webglAddon: { _renderer: renderer }
  } as unknown as ManagedPaneInternal
  atlasModule.trackTerminalWebglAtlasPane(pane)
  return {
    pane,
    terminal,
    renderer,
    output: () => atlasModule.noteTerminalWebglAtlasOutput(pane.terminal)
  }
}

async function loadModule(navigatorStub: { userAgent: string; maxTouchPoints?: number }) {
  vi.resetModules()
  vi.stubGlobal('navigator', navigatorStub)
  const atlas = await import('./terminal-webgl-atlas-memory-rebuild')
  const interaction = await import('./terminal-webgl-atlas-rebuild-interaction')
  atlas.setTerminalWebglAtlasRebuilder((panes, shouldReattach) => {
    rebuilds.push(panes)
    reattached.push(panes.filter(shouldReattach))
  })
  return { ...atlas, ...interaction }
}

describe('terminal WebGL atlas-memory rebuild', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    rebuilds.length = 0
    reattached.length = 0
    visibleContainers.clear()
    visibilityScans.count = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('never rebuilds an atlas that grew without PTY output into it', async () => {
    const atlas = await loadModule({ userAgent: MAC_AGENT })
    const { pane } = fakePane(atlas, newAtlas())
    for (let i = 0; i < 20; i++) {
      atlas.handleTerminalWebglAtlasPage(LARGE_PAGE, pane)
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(rebuilds).toHaveLength(0)
  })

  it('never rebuilds while output into the atlas never pauses, with one pending timer at most', async () => {
    const atlas = await loadModule({ userAgent: MAC_AGENT })
    const busy = fakePane(atlas, newAtlas())
    atlas.handleTerminalWebglAtlasPage(LARGE_PAGE, busy.pane)
    for (let i = 0; i < 3_000; i++) {
      busy.output()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(rebuilds).toHaveLength(0)
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    await vi.advanceTimersByTimeAsync(QUIET)
    expect(rebuilds).toEqual([[busy.pane]])
  })

  it('rebuilds only the panes that share the grown atlas, re-armed only by their own output', async () => {
    const atlas = await loadModule({ userAgent: MAC_AGENT })
    const grown = newAtlas()
    const a = fakePane(atlas, grown)
    const b = fakePane(atlas, grown, false)
    const other = fakePane(atlas, newAtlas())
    a.output()
    atlas.handleTerminalWebglAtlasPage(LARGE_PAGE, a.pane)
    await vi.advanceTimersByTimeAsync(QUIET)
    expect(rebuilds).toEqual([[a.pane, b.pane]])
    atlas.handleTerminalWebglAtlasPage(LARGE_PAGE, a.pane)
    for (let i = 0; i < 6; i++) {
      other.output()
      await vi.advanceTimersByTimeAsync(INTERVAL)
    }
    expect(rebuilds).toHaveLength(1)
  })

  it('visits only the due atlas owners on each attempt, however many terminals are attached', async () => {
    const atlas = await loadModule({ userAgent: MAC_AGENT })
    const atlasReads = { count: 0 }
    for (let i = 0; i < 300; i++) {
      const { pane } = fakePane(atlas, newAtlas())
      const addon = pane.webglAddon
      Object.defineProperty(pane, 'webglAddon', {
        get: () => {
          atlasReads.count++
          return addon
        }
      })
    }
    const visible = fakePane(atlas, newAtlas())
    visible.terminal.modes.synchronizedOutputMode = true
    visible.output()
    atlas.handleTerminalWebglAtlasPage(LARGE_PAGE, visible.pane)
    await vi.advanceTimersByTimeAsync(QUIET + 3 * INTERVAL)
    expect(rebuilds).toHaveLength(0)
    expect(atlasReads.count).toBe(0)
  })
})
