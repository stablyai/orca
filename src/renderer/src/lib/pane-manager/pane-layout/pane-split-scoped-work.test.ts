// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as PaneWebglRenderer from '../terminal-rendering/pane-webgl-renderer'
import { attachWebglAfterFitIfMissing } from '../terminal-rendering/pane-webgl-renderer'
import { splitPaneAroundMountedSubtree } from './pane-subtree-split'
import { clearPendingSplitScrollRestore } from '../terminal-scroll/pane-split-scroll'
import type { ManagedPaneInternal } from '../pane-manager-types'

vi.mock('../pane-lifecycle', () => ({
  openTerminal: vi.fn(),
  disposePane: vi.fn()
}))

vi.mock('../terminal-rendering/pane-webgl-renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof PaneWebglRenderer>()
  return {
    ...actual,
    attachWebgl: vi.fn((pane: ManagedPaneInternal) => {
      pane.webglReparentReattachPending = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unit test stub only exercises webglAddon presence and dispose().
      pane.webglAddon = { dispose: vi.fn() } as unknown as ManagedPaneInternal['webglAddon']
    }),
    disposeWebgl: vi.fn((pane: ManagedPaneInternal) => {
      pane.webglAddon = null
    })
  }
})

function makeMockPane(
  id: number,
  leafId: string,
  withWebgl = true,
  bufferType: 'normal' | 'alternate' = 'normal'
): ManagedPaneInternal {
  const container = document.createElement('div')
  container.className = 'pane'
  container.dataset.paneId = String(id)
  container.dataset.leafId = leafId
  const xtermContainer = document.createElement('div')
  container.appendChild(xtermContainer)
  const buffer = {
    type: bufferType,
    baseY: 0,
    viewportY: 0,
    cursorY: 0,
    length: 1,
    getLine: () => undefined
  }
  const terminal = {
    cols: 80,
    rows: 24,
    options: {},
    focus: vi.fn(),
    refresh: vi.fn(),
    scrollToLine: vi.fn(),
    scrollToBottom: vi.fn(),
    registerMarker: vi.fn(() => null),
    buffer: {
      active: buffer,
      normal: buffer,
      onBufferChange: vi.fn(() => ({ dispose: vi.fn() }))
    }
  }
  const stub = {
    id,
    leafId,
    stablePaneId: leafId,
    container,
    xtermContainer,
    terminal,
    gpuRenderingEnabled: true,
    terminalGpuAcceleration: 'on',
    webglAttachmentDeferred: false,
    webglDisabledAfterContextLoss: false,
    webglAttachFailedSinceRecovery: false,
    webglReparentReattachPending: false,
    webglAddon: withWebgl
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unit test stub only exercises webglAddon presence and dispose().
        ({ dispose: vi.fn() } as unknown as ManagedPaneInternal['webglAddon'])
      : null,
    pendingSplitScrollState: null,
    pendingSplitScrollRafIds: [],
    pendingSplitScrollTimerId: null,
    pendingSplitScrollBufferDisposable: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only fields exercised by splitPaneAroundMountedSubtree.
  return stub as unknown as ManagedPaneInternal
}

function makeSplitHarness(pane1: ManagedPaneInternal) {
  const root = document.createElement('div')
  root.appendChild(pane1.container)
  const panes = new Map<number, ManagedPaneInternal>([[1, pane1]])
  const leafToId = new Map<string, number>([['leaf-1', 1]])
  let nextId = 2
  let activePaneId: number | null = 1

  const splitOnce = (sourceLeafId: string, newLeafId: string) => {
    let pendingDuringPublish: boolean | undefined
    const created = splitPaneAroundMountedSubtree({
      sourceLeafIds: [sourceLeafId],
      fallbackPaneId: leafToId.get(sourceLeafId)!,
      direction: 'vertical',
      opts: { leafId: newLeafId },
      panes,
      root,
      styleOptions: {},
      managerOptions: { linkOpenHint: () => '' },
      getNumericIdForLeaf: (leafId) => leafToId.get(leafId) ?? null,
      createPaneInternal: (hint) => {
        const id = nextId++
        const leafId = hint ?? `leaf-${id}`
        const p = makeMockPane(id, leafId, false)
        panes.set(id, p)
        leafToId.set(leafId, id)
        return p
      },
      createDivider: () => {
        const d = document.createElement('div')
        d.className = 'pane-divider'
        return d
      },
      publishPaneCreated: () => {
        // Simulate an intermediate safeFit calling attachWebglAfterFitIfMissing during publishPaneCreated.
        pendingDuringPublish = pane1.webglReparentReattachPending
        attachWebglAfterFitIfMissing(pane1)
      },
      getDragCallbacks: () => ({
        getRoot: () => root,
        getPanes: () => panes,
        getActivePaneId: () => activePaneId,
        setActivePaneId: (id) => {
          activePaneId = id
        },
        getStyleOptions: () => ({}),
        getManagerOptions: () => ({ linkOpenHint: () => '' }),
        createDivider: () => document.createElement('div'),
        isDestroyed: () => false,
        safeFit: vi.fn(),
        applyActivePaneStyles: vi.fn(),
        refitPanesUnder: vi.fn()
      }),
      activePaneId,
      setActivePaneId: (id) => {
        activePaneId = id
      },
      isDestroyed: () => false
    })
    return { created, pendingDuringPublish }
  }

  return splitOnce
}

describe('splitPaneAroundMountedSubtree scoped WebGL reparent invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const handle = setTimeout(() => cb(performance.now()), 16)
      return Number(handle)
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('blocks premature WebGL reattach during split publishPaneCreated and restores once after rapid consecutive splits', () => {
    const pane1 = makeMockPane(1, 'leaf-1', true)
    const splitOnce = makeSplitHarness(pane1)

    const first = splitOnce('leaf-1', 'leaf-2')
    expect(first.created).not.toBeNull()
    // Without the fix, webglReparentReattachPending is false and intermediate fits synchronously rebuild WebGL.
    expect(first.pendingDuringPublish).toBe(true)
    expect(pane1.webglAddon).toBeNull()

    // Second split before the 200ms settle timer fires must still preserve pending WebGL reattach.
    vi.advanceTimersByTime(50)
    const second = splitOnce('leaf-1', 'leaf-3')
    expect(second.created).not.toBeNull()
    expect(second.pendingDuringPublish).toBe(true)

    // Once the 200ms settle timer finishes, WebGL reattaches and the pending flag clears.
    vi.advanceTimersByTime(250)
    expect(pane1.webglReparentReattachPending).toBe(false)
    expect(pane1.webglAddon).not.toBeNull()

    // Clearing pending split restore resets the pending flag cleanly.
    pane1.webglReparentReattachPending = true
    clearPendingSplitScrollRestore(pane1)
    expect(pane1.webglReparentReattachPending).toBe(false)
  })
  it('ends the publish-time WebGL block at settle while an alt-screen TUI keeps the reattach deferred', () => {
    const pane1 = makeMockPane(1, 'leaf-1', true, 'alternate')
    const splitOnce = makeSplitHarness(pane1)

    expect(splitOnce('leaf-1', 'leaf-2').pendingDuringPublish).toBe(true)
    vi.advanceTimersByTime(250)
    // Still in the alternate buffer: the normal-buffer callback has not run, but later fits must be free to heal WebGL.
    expect(pane1.webglAddon).toBeNull()
    expect(pane1.webglReparentReattachPending).toBe(false)
  })
})
