import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { registerLivePaneManager, unregisterLivePaneManager } from '../pane-manager-registry'
import { canLightResumePaneRendering, resumePaneRendering } from './pane-rendering-control'
import { collectPaneRenderingDiagnostics } from './pane-rendering-diagnostics'
import {
  attachWebglAfterFitIfMissing,
  disposeWebgl,
  paneCellMeasurement,
  shouldUseTerminalWebgl
} from './pane-webgl-renderer'
import {
  noteLiveTerminalWebglContext,
  resetTerminalWebglAutoDecision
} from './terminal-webgl-auto-policy'

function makeFakePane(
  id: number,
  webglAddon: ManagedPaneInternal['webglAddon']
): ManagedPaneInternal {
  return {
    id,
    terminalGpuAcceleration: 'auto',
    gpuRenderingEnabled: true,
    webglAttachmentDeferred: false,
    webglDisabledAfterContextLoss: false,
    webglAttachFailedSinceRecovery: false,
    hasComplexScriptOutput: false,
    webglAddon,
    container: { closest: () => null },
    terminal: {
      options: { cursorBlink: true },
      rows: 24,
      refresh: vi.fn(),
      _core: { _renderService: { _renderer: { value: {} } } }
    }
  } as unknown as ManagedPaneInternal
}

describe('Windows terminal WebGL auto-policy lifetime and display invalidation', () => {
  let webgl2Calls = 0
  let mockRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)'
  let screenState: EventTarget & {
    width: number
    height: number
    colorDepth: number
    isExtended: boolean
  }
  let windowTarget: EventTarget
  let registeredManager: Parameters<typeof registerLivePaneManager>[0] | null = null
  const liveAddons: object[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    webgl2Calls = 0
    mockRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)'
    screenState = Object.assign(new EventTarget(), {
      width: 1920,
      height: 1080,
      colorDepth: 24,
      isExtended: false
    })
    windowTarget = new EventTarget()

    vi.stubGlobal('navigator', {
      platform: 'Win32',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    })
    vi.stubGlobal('window', {
      screen: screenState,
      devicePixelRatio: 1,
      api: { ui: { getZoomLevel: () => 0 } },
      addEventListener: windowTarget.addEventListener.bind(windowTarget),
      removeEventListener: windowTarget.removeEventListener.bind(windowTarget)
    })
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 300,
        height: 150,
        getContext: (type: string) => {
          if (type !== 'webgl2') {
            return null
          }
          webgl2Calls += 1
          return {
            getExtension: (name: string) =>
              name === 'WEBGL_debug_renderer_info'
                ? { UNMASKED_RENDERER_WEBGL: 1, UNMASKED_VENDOR_WEBGL: 2 }
                : name === 'WEBGL_lose_context'
                  ? { loseContext: vi.fn() }
                  : null,
            getParameter: (param: number) => (param === 1 ? mockRenderer : 'Google Inc. (NVIDIA)')
          }
        }
      })
    })
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    if (registeredManager) {
      unregisterLivePaneManager(registeredManager)
      registeredManager = null
    }
    for (const addon of liveAddons.splice(0)) {
      noteLiveTerminalWebglContext(addon, false)
    }
    resetTerminalWebglAutoDecision()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps Windows yes across resumes, fits and measurements with a live context, and rechecks once on display change', () => {
    const addon = {
      dispose: vi.fn(),
      _renderer: { _gl: { isContextLost: () => false } }
    } as unknown as NonNullable<ManagedPaneInternal['webglAddon']>
    const livePane = makeFakePane(1, addon)
    const domPane = makeFakePane(2, null)

    expect(shouldUseTerminalWebgl(livePane)).toBe(true)
    expect(webgl2Calls).toBe(1)
    liveAddons.push(addon)
    noteLiveTerminalWebglContext(addon, true)

    const panes = new Map<number, ManagedPaneInternal>([
      [livePane.id, livePane],
      [domPane.id, domPane]
    ])
    registeredManager = {
      resetWebglTextureAtlases: () => {},
      isVisibleForAtlasRecovery: () => true,
      forEachInternalPane: (visit) => {
        for (const pane of panes.values()) {
          if (visit(pane) === true) {
            return true
          }
        }
        return false
      }
    }
    registerLivePaneManager(registeredManager)

    for (let step = 0; step < 10; step++) {
      vi.advanceTimersByTime(40_000)
      resumePaneRendering([livePane])
      canLightResumePaneRendering((visit) => visit(livePane) === true)
      expect(paneCellMeasurement(livePane)).toBe('webgl')
      expect(paneCellMeasurement(domPane)).toBe('pending-webgl')
      attachWebglAfterFitIfMissing(livePane)
      collectPaneRenderingDiagnostics(panes)
      // Ordinary window resize with unchanged display dimensions must not drop "yes".
      windowTarget.dispatchEvent(new Event('resize'))
    }
    expect(webgl2Calls).toBe(1)

    // Display size change drops "yes" once and rechecks once immediately while visible.
    screenState.width = 1440
    screenState.height = 900
    screenState.dispatchEvent(new Event('change'))
    windowTarget.dispatchEvent(new Event('resize'))
    expect(webgl2Calls).toBe(2)
    expect(livePane.webglAddon).toBe(addon)

    // Switching to an RDP software adapter on a later display change disposes the visible WebGL addon.
    mockRenderer = 'Microsoft Basic Render Driver'
    screenState.width = 1280
    screenState.height = 720
    screenState.dispatchEvent(new Event('change'))
    expect(webgl2Calls).toBe(3)
    expect(livePane.webglAddon).toBeNull()
    expect(addon.dispose).toHaveBeenCalledTimes(1)

    // After the "no" answer expires with no live contexts left, read-only paths still make zero probes.
    disposeWebgl(livePane)
    vi.advanceTimersByTime(40_000)
    expect(paneCellMeasurement(domPane)).toBe('dom')
    attachWebglAfterFitIfMissing(domPane)
    expect(collectPaneRenderingDiagnostics(panes)[0]?.terminalWebglAutoDecision).toBeNull()
    expect(webgl2Calls).toBe(3)

    // The next real attach check re-probes once and picks up the restored hardware adapter.
    mockRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)'
    expect(shouldUseTerminalWebgl(domPane)).toBe(true)
    expect(webgl2Calls).toBe(4)
  })
})
