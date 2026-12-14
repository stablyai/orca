import { afterEach, describe, expect, it, vi } from 'vitest'
import { preventSecondaryMenuSelection } from './prevent-secondary-menu-selection'

afterEach(() => {
  vi.unstubAllGlobals()
})

function pointerEvent(
  overrides: Record<string, boolean | number> = {}
): Parameters<typeof preventSecondaryMenuSelection>[0] {
  return {
    button: 0,
    ctrlKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides
  }
}

describe('preventSecondaryMenuSelection', () => {
  it('blocks macOS Ctrl-click and secondary clicks', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)' })
    const macControlClick = pointerEvent({ ctrlKey: true })
    const secondaryClick = pointerEvent({ button: 2 })

    preventSecondaryMenuSelection(macControlClick)
    preventSecondaryMenuSelection(secondaryClick)

    expect(macControlClick.preventDefault).toHaveBeenCalledOnce()
    expect(macControlClick.stopPropagation).toHaveBeenCalledOnce()
    expect(secondaryClick.preventDefault).toHaveBeenCalledOnce()
    expect(secondaryClick.stopPropagation).toHaveBeenCalledOnce()
  })

  it('keeps ordinary clicks and Linux Ctrl-clicks available', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
    const ordinaryClick = pointerEvent()
    const linuxControlClick = pointerEvent({ ctrlKey: true })

    preventSecondaryMenuSelection(ordinaryClick)
    preventSecondaryMenuSelection(linuxControlClick)

    expect(ordinaryClick.preventDefault).not.toHaveBeenCalled()
    expect(ordinaryClick.stopPropagation).not.toHaveBeenCalled()
    expect(linuxControlClick.preventDefault).not.toHaveBeenCalled()
    expect(linuxControlClick.stopPropagation).not.toHaveBeenCalled()
  })
})
