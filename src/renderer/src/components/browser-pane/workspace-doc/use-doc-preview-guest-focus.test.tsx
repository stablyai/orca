// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireWebviewsDragPassthrough } from '../host-guest/drag/webview-drag-passthrough'
import { beginTabStripPointerGesture } from '../../tab-bar/strip/tab-strip-pointer-gesture'
import { useDocPreviewGuestFocus } from './use-doc-preview-guest-focus'

describe('useDocPreviewGuestFocus', () => {
  let guest: HTMLElement
  let focusGuest: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    guest = document.createElement('div')
    guest.tabIndex = 0
    document.body.appendChild(guest)
    focusGuest = vi.spyOn(guest, 'focus')
    renderHook(() =>
      useDocPreviewGuestFocus({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
        webviewRef: { current: guest as unknown as Electron.WebviewTag },
        holdsGuestFocus: true,
        ready: true,
        previewId: 'preview-1',
        remintCount: 0
      })
    )
    vi.advanceTimersToNextFrame()
    guest.blur()
    focusGuest.mockClear()
  })

  afterEach(() => {
    guest.remove()
    vi.useRealTimers()
  })

  it('offers focus back to the guest when the window regains focus', () => {
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(guest)
  })

  it('leaves focus with the embedder while a press that refocused the window is held', () => {
    window.dispatchEvent(new Event('pointerdown'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()

    expect(focusGuest).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(guest)
  })

  it('holds a re-offer whose frame is still pending when the press arrives', () => {
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('pointerdown'))
    vi.advanceTimersToNextFrame()

    expect(focusGuest).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(guest)
  })

  it('re-offers on the next window focus after a press whose release never arrived', () => {
    window.dispatchEvent(new Event('pointerdown'))
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(guest)
  })

  it('does not pull focus on a press that brought no window focus', () => {
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()
    guest.blur()
    focusGuest.mockClear()

    window.dispatchEvent(new Event('pointerdown'))
    window.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersToNextFrame()

    expect(focusGuest).not.toHaveBeenCalled()
  })
})

describe('useDocPreviewGuestFocus drag and tab-strip guards', () => {
  let guest: HTMLElement
  let focusGuest: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    guest = document.createElement('div')
    guest.tabIndex = 0
    document.body.appendChild(guest)
    focusGuest = vi.spyOn(guest, 'focus')
  })

  afterEach(() => {
    guest.remove()
    vi.useRealTimers()
  })

  it('defers guest focus while drag passthrough is active until passthrough releases', () => {
    const releasePassthrough = acquireWebviewsDragPassthrough()
    try {
      const { rerender } = renderHook(
        ({ holdsGuestFocus, ready }: { holdsGuestFocus: boolean; ready: boolean }) =>
          useDocPreviewGuestFocus({
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
            webviewRef: { current: guest as unknown as Electron.WebviewTag },
            holdsGuestFocus,
            ready,
            previewId: 'preview-drag',
            remintCount: 0
          }),
        { initialProps: { holdsGuestFocus: false, ready: false } }
      )

      rerender({ holdsGuestFocus: true, ready: true })
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()

      act(() => {
        releasePassthrough()
      })
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)
    } finally {
      releasePassthrough()
    }
  })

  it('defers initial guest focus until tab-strip gesture release and skips when drag or blur interrupts', () => {
    const cleanups: (() => void)[] = []
    const releaseGesture1 = beginTabStripPointerGesture()
    cleanups.push(releaseGesture1)
    try {
      const { rerender, unmount } = renderHook(
        ({ holdsGuestFocus }: { holdsGuestFocus: boolean }) =>
          useDocPreviewGuestFocus({
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
            webviewRef: { current: guest as unknown as Electron.WebviewTag },
            holdsGuestFocus,
            ready: true,
            previewId: 'preview-strip',
            remintCount: 0
          }),
        { initialProps: { holdsGuestFocus: false } }
      )

      rerender({ holdsGuestFocus: true })
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()

      releaseGesture1()
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)

      // Skips if drag passthrough became active before gesture release.
      guest.blur()
      focusGuest.mockClear()
      rerender({ holdsGuestFocus: false })
      const releaseGesture2 = beginTabStripPointerGesture()
      cleanups.push(releaseGesture2)
      rerender({ holdsGuestFocus: true })
      let releasePassthrough: () => void = () => {}
      act(() => {
        releasePassthrough = acquireWebviewsDragPassthrough()
      })
      cleanups.push(releasePassthrough)
      releaseGesture2()
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()
      act(() => {
        releasePassthrough()
      })
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)

      // Skips if window blur fires during the gesture (including when blur releases the gesture first).
      guest.blur()
      focusGuest.mockClear()
      rerender({ holdsGuestFocus: false })
      const releaseGesture3 = beginTabStripPointerGesture()
      cleanups.push(releaseGesture3)
      rerender({ holdsGuestFocus: true })
      const onBlurRelease = (): void => {
        releaseGesture3()
      }
      window.addEventListener('blur', onBlurRelease, { once: true })
      window.dispatchEvent(new Event('blur'))
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()
      unmount()
    } finally {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  })

  it('holds an in-flight initial assertive offer on pointerdown until pointerup', () => {
    renderHook(() =>
      useDocPreviewGuestFocus({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
        webviewRef: { current: guest as unknown as Electron.WebviewTag },
        holdsGuestFocus: true,
        ready: true,
        previewId: 'preview-assertive',
        remintCount: 0
      })
    )

    window.dispatchEvent(new Event('pointerdown'))
    vi.advanceTimersToNextFrame()
    expect(focusGuest).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(guest)
  })

  it('defers window focus reoffer while a tab-strip pointer gesture is open even if the effect mounted after pointerdown', () => {
    const releaseGesture = beginTabStripPointerGesture()
    try {
      renderHook(() =>
        useDocPreviewGuestFocus({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
          webviewRef: { current: guest as unknown as Electron.WebviewTag },
          holdsGuestFocus: true,
          ready: true,
          previewId: 'preview-reoffer-gesture',
          remintCount: 0
        })
      )

      window.dispatchEvent(new Event('focus'))
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()

      releaseGesture()
      window.dispatchEvent(new Event('pointerup'))
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)
    } finally {
      releaseGesture()
    }
  })

  it('yields to another focused input when drag passthrough ends on an already-offered preview', () => {
    const searchInput = document.createElement('input')
    document.body.appendChild(searchInput)
    let releasePassthrough: () => void = () => {}
    try {
      renderHook(() =>
        useDocPreviewGuestFocus({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
          webviewRef: { current: guest as unknown as Electron.WebviewTag },
          holdsGuestFocus: true,
          ready: true,
          previewId: 'preview-passthrough-yield',
          remintCount: 0
        })
      )
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)

      searchInput.focus()
      focusGuest.mockClear()

      act(() => {
        releasePassthrough = acquireWebviewsDragPassthrough()
      })
      act(() => {
        releasePassthrough()
      })
      vi.advanceTimersToNextFrame()

      expect(focusGuest).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(searchInput)
    } finally {
      releasePassthrough()
      searchInput.remove()
    }
  })

  it('skips offering guest focus after passthrough ends while the window is blurred', () => {
    let releasePassthrough: () => void = () => {}
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    try {
      renderHook(() =>
        useDocPreviewGuestFocus({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only focuses the element and compares it with document.activeElement.
          webviewRef: { current: guest as unknown as Electron.WebviewTag },
          holdsGuestFocus: true,
          ready: true,
          previewId: 'preview-blurred-passthrough',
          remintCount: 0
        })
      )
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)

      guest.blur()
      focusGuest.mockClear()

      act(() => {
        releasePassthrough = acquireWebviewsDragPassthrough()
      })
      hasFocusSpy.mockReturnValue(false)
      act(() => {
        releasePassthrough()
      })
      vi.advanceTimersToNextFrame()
      expect(focusGuest).not.toHaveBeenCalled()

      hasFocusSpy.mockReturnValue(true)
      window.dispatchEvent(new Event('focus'))
      vi.advanceTimersToNextFrame()
      expect(document.activeElement).toBe(guest)
    } finally {
      hasFocusSpy.mockRestore()
      releasePassthrough()
    }
  })
})
