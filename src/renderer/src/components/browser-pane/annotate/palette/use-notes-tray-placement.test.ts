// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNotesTrayPlacement } from './use-notes-tray-placement'

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function pageWithChipAt(chipLeft: number, chipTop = 8): { current: HTMLElement } {
  const container = document.createElement('div')
  container.getBoundingClientRect = () => new DOMRect(100, 50, 800, 600)
  const palette = document.createElement('div')
  palette.setAttribute('data-browser-annotate-palette', '')
  const chip = document.createElement('button')
  chip.setAttribute('data-browser-annotate-notes-chip', '')
  chip.getBoundingClientRect = () => new DOMRect(100 + chipLeft, 50 + chipTop, 70, 28)
  palette.append(chip)
  container.append(palette)
  document.body.append(container)
  return { current: container }
}

describe('notes list placement computed from the chip and page rects it is given', () => {
  it('returns a place 6px under the chip rect, left-aligned with it', () => {
    const ref = pageWithChipAt(200)
    const { result } = renderHook(() => useNotesTrayPlacement(ref, true))

    expect(result.current).toMatchObject({ top: 42, left: 200, width: 320, bottom: 'auto' })
  })

  it('clamps the returned left edge inside the page rect for a chip at the right edge', () => {
    const ref = pageWithChipAt(760)
    const { result } = renderHook(() => useNotesTrayPlacement(ref, true))

    expect(result.current).toMatchObject({ left: 468 })
  })

  it('returns a place above the chip when the palette sits low on the page', () => {
    const ref = pageWithChipAt(200, 556)
    const { result } = renderHook(() => useNotesTrayPlacement(ref, true))

    expect(result.current).toMatchObject({
      top: 'auto',
      bottom: 50,
      maxHeight: 'calc(100% - 62px)'
    })
  })

  it('returns no placement while the list is closed', () => {
    const ref = pageWithChipAt(200)
    const { result } = renderHook(() => useNotesTrayPlacement(ref, false))

    expect(result.current).toBeUndefined()
  })

  it('clears an above-palette hint pill instead of opening behind it', () => {
    const ref = pageWithChipAt(200, 556)
    const palette = ref.current.querySelector<HTMLElement>('[data-browser-annotate-palette]')!
    palette.getBoundingClientRect = () => new DOMRect(280, 601, 220, 36)
    const hint = document.createElement('div')
    hint.setAttribute('data-browser-annotate-hint', '')
    hint.getBoundingClientRect = () => new DOMRect(280, 569, 220, 24)
    ref.current.append(hint)

    const { result } = renderHook(() => useNotesTrayPlacement(ref, true))

    // Container bottom is 650; hint top is 569 -> bottom = 650 - 569 + 6 = 87.
    expect(result.current).toMatchObject({
      top: 'auto',
      bottom: 87,
      maxHeight: 'calc(100% - 99px)'
    })
  })

  it('coalesces palette inline style mutations during drag to one animation frame', async () => {
    const queuedFrames = new Map<number, FrameRequestCallback>()
    let nextFrameId = 1
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++
      queuedFrames.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      queuedFrames.delete(id)
    })

    const ref = pageWithChipAt(200)
    const palette = ref.current.querySelector<HTMLElement>('[data-browser-annotate-palette]')!
    const chip = ref.current.querySelector<HTMLElement>('[data-browser-annotate-notes-chip]')!
    let chipLeft = 200
    const chipRectSpy = vi.fn(() => new DOMRect(100 + chipLeft, 58, 70, 28))
    chip.getBoundingClientRect = chipRectSpy

    const { result, unmount } = renderHook(() => useNotesTrayPlacement(ref, true))
    expect(chipRectSpy).toHaveBeenCalledTimes(1)
    expect(result.current).toMatchObject({ left: 200 })
    chipRectSpy.mockClear()

    // Multiple inline style writes in the same frame must not trigger synchronous layout reads.
    chipLeft = 240
    palette.style.left = '240px'
    chipLeft = 300
    palette.style.left = '300px'
    chipLeft = 360
    palette.style.left = '360px'
    await Promise.resolve()

    expect(chipRectSpy).toHaveBeenCalledTimes(0)
    expect(queuedFrames.size).toBe(1)

    act(() => {
      const callbacks = Array.from(queuedFrames.values())
      queuedFrames.clear()
      for (const cb of callbacks) {
        cb(performance.now())
      }
    })
    expect(chipRectSpy).toHaveBeenCalledTimes(1)
    expect(result.current).toMatchObject({ left: 360 })

    // Unmounting cancels any pending scheduled frame.
    chipRectSpy.mockClear()
    chipLeft = 400
    palette.style.left = '400px'
    await Promise.resolve()
    expect(queuedFrames.size).toBe(1)
    unmount()
    expect(queuedFrames.size).toBe(0)
  })
})
