// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PALETTE_BOTTOM_INSET_PX } from './palette-placement'
import { BROWSER_FIND_BAR_ATTRIBUTE, usePaletteTopOffset } from './use-palette-top-offset'

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let queuedFrames: Map<number, FrameRequestCallback>
let nextFrameId: number

function flushFrames(): void {
  const callbacks = Array.from(queuedFrames.values())
  queuedFrames.clear()
  for (const callback of callbacks) {
    callback(performance.now())
  }
}

beforeEach(() => {
  queuedFrames = new Map()
  nextFrameId = 1
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrameId++
    queuedFrames.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queuedFrames.delete(id)
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function setupPaletteScene({
  withFindBar = false,
  withVisibleStatusBubble = false
}: {
  withFindBar?: boolean
  withVisibleStatusBubble?: boolean
}): {
  bounds: HTMLDivElement
  palette: HTMLDivElement
  labelProbe: HTMLSpanElement
  paletteRectSpy: ReturnType<typeof vi.fn<() => DOMRect>>
  setPaletteLeft: (left: number) => void
} {
  const bounds = document.createElement('div')
  Object.defineProperty(bounds, 'clientWidth', { configurable: true, value: 800 })
  bounds.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

  const palette = document.createElement('div')
  let paletteLeft = 100
  const paletteRectSpy = vi.fn(() => new DOMRect(paletteLeft, 540, 200, 36))
  palette.getBoundingClientRect = paletteRectSpy

  const labelProbe = document.createElement('span')
  Object.defineProperty(labelProbe, 'offsetWidth', { configurable: true, value: 120 })
  palette.append(labelProbe)
  bounds.append(palette)

  if (withFindBar) {
    const findBar = document.createElement('div')
    findBar.setAttribute(BROWSER_FIND_BAR_ATTRIBUTE, '')
    findBar.getBoundingClientRect = () => new DOMRect(500, 8, 280, 36)
    bounds.append(findBar)
  }

  if (withVisibleStatusBubble) {
    const bubble = document.createElement('div')
    bubble.setAttribute('data-browser-link-status', '')
    bubble.setAttribute('data-browser-link-status-visible', '')
    bubble.getBoundingClientRect = () => new DOMRect(0, 570, 260, 24)
    bounds.append(bubble)
  }

  document.body.append(bounds)
  return {
    bounds,
    palette,
    labelProbe,
    paletteRectSpy,
    setPaletteLeft: (left: number) => {
      paletteLeft = left
      palette.style.left = `${left}px`
    }
  }
}

describe('usePaletteTopOffset', () => {
  it('coalesces palette inline style mutations during drag to one animation frame', async () => {
    const { bounds, palette, labelProbe, paletteRectSpy, setPaletteLeft } = setupPaletteScene({
      withVisibleStatusBubble: true
    })
    const onMinTopChange = vi.fn()
    const onBottomInsetChange = vi.fn()

    renderHook(() =>
      usePaletteTopOffset(
        bounds,
        { current: palette },
        { current: labelProbe },
        true,
        onMinTopChange,
        onBottomInsetChange
      )
    )

    // Initial mount measures synchronously in useLayoutEffect so overlap is cleared before paint.
    expect(paletteRectSpy).toHaveBeenCalledTimes(1)
    expect(onBottomInsetChange).toHaveBeenLastCalledWith(38)
    paletteRectSpy.mockClear()

    // Simulate multiple pointermove style writes within a single frame.
    setPaletteLeft(120)
    setPaletteLeft(160)
    setPaletteLeft(400)
    // Flush MutationObserver microtasks.
    await Promise.resolve()

    // No synchronous layout reads should happen in MutationObserver microtasks.
    expect(paletteRectSpy).toHaveBeenCalledTimes(0)
    expect(queuedFrames.size).toBe(1)

    // Advancing one animation frame performs a single coalesced measurement.
    act(() => flushFrames())
    expect(paletteRectSpy).toHaveBeenCalledTimes(1)
    expect(onBottomInsetChange).toHaveBeenLastCalledWith(PALETTE_BOTTOM_INSET_PX)
  })

  it('cancels pending animation frame on unmount', async () => {
    const { bounds, palette, labelProbe, paletteRectSpy, setPaletteLeft } = setupPaletteScene({
      withFindBar: true
    })
    const onMinTopChange = vi.fn()

    const { unmount } = renderHook(() =>
      usePaletteTopOffset(
        bounds,
        { current: palette },
        { current: labelProbe },
        true,
        onMinTopChange
      )
    )

    paletteRectSpy.mockClear()
    setPaletteLeft(520)
    await Promise.resolve()
    expect(queuedFrames.size).toBe(1)

    unmount()
    expect(queuedFrames.size).toBe(0)
    act(() => flushFrames())
    expect(paletteRectSpy).toHaveBeenCalledTimes(0)
  })
})
