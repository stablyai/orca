import { describe, expect, it } from 'vitest'
import { browserExtensionPopupAnchorRect } from './browser-extension-popup-anchor'

describe('browserExtensionPopupAnchorRect', () => {
  const button = { left: 700, top: 8, width: 24, bottom: 32 }

  it('runs down to the toolbar row bottom so the popup clears its border', () => {
    expect(
      browserExtensionPopupAnchorRect(button, { left: 0, top: 0, width: 800, bottom: 41 })
    ).toEqual({ x: 700, y: 8, width: 24, height: 33 })
  })

  it('uses the button alone outside a toolbar row', () => {
    expect(browserExtensionPopupAnchorRect(button, null)).toEqual({
      x: 700,
      y: 8,
      width: 24,
      height: 24
    })
  })
})
