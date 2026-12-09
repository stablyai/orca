// On web, mousedown's default moves focus and clears the selection before the click lands.
export const KEEP_FOCUS_ON_MOUSE_DOWN_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}
