import type { BrowserExtensionAnchorRect } from '../../../../../../shared/browser/extensions/browser-extension-toolbar-types'

type ClientRect = { left: number; top: number; width: number; bottom: number }

/**
 * The rect an extension popup opens under: the button's, extended down to the bottom edge of the
 * toolbar row it sits in. Why: the popup is a native window drawn over the page, and the button
 * ends above the row's padding and border, so a gap measured from the button tucked the popup
 * into the toolbar instead of clearing it.
 */
export function browserExtensionPopupAnchorRect(
  button: ClientRect,
  row: ClientRect | null
): BrowserExtensionAnchorRect {
  const bottom = Math.max(button.bottom, row?.bottom ?? button.bottom)
  return { x: button.left, y: button.top, width: button.width, height: bottom - button.top }
}
