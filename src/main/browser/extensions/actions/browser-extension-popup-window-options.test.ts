import { describe, expect, it } from 'vitest'
import { BROWSER_EXTENSION_POPUP_WINDOW_CHROME } from './browser-extension-popup-window-options'

describe('BROWSER_EXTENSION_POPUP_WINDOW_CHROME', () => {
  it('keeps square corners so the extension page is never clipped', () => {
    expect(BROWSER_EXTENSION_POPUP_WINDOW_CHROME).toMatchObject({
      frame: false,
      roundedCorners: false,
      hasShadow: true
    })
  })
})
