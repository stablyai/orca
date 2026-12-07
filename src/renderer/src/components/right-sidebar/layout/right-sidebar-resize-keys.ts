// Keyboard resizing for the right sidebar's edge: Arrow moves 16px, Shift+Arrow 64px, Home and End go
// to the narrowest and widest. The sidebar sits on the right, so Left widens it.
const KEY_STEP_PX = 16
const KEY_BIG_STEP_PX = 64

/** The width a key on the sidebar's resize handle asks for, or null when the key doesn't resize. */
export function rightSidebarKeyboardWidth(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
  width: number,
  minWidth: number,
  maxWidth: number
): number | null {
  const step = event.shiftKey ? KEY_BIG_STEP_PX : KEY_STEP_PX
  const target =
    event.key === 'ArrowLeft'
      ? width + step
      : event.key === 'ArrowRight'
        ? width - step
        : event.key === 'Home'
          ? minWidth
          : event.key === 'End'
            ? maxWidth
            : null
  return target === null ? null : Math.min(maxWidth, Math.max(minWidth, target))
}
