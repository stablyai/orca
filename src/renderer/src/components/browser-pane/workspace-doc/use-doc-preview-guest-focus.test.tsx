// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
