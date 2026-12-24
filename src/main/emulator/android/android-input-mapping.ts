import { EmulatorError } from '../emulator-errors'
import type { EmulatorKeyName } from '../../../shared/emulator/emulator-key-name'

export type DeviceScreenSize = { width: number; height: number }

// Input uses normalized coordinates, while the last addressable device pixel is dimension - 1.
function toPixel(normalized: number, dimension: number): number {
  const rounded = Math.round(normalized * dimension)
  const max = dimension - 1
  if (rounded < 0) {
    return 0
  }
  if (rounded > max) {
    return max
  }
  return rounded
}

export function normalizedToDevicePixels(
  x: number,
  y: number,
  size: DeviceScreenSize
): { x: number; y: number } {
  return {
    x: toPixel(x, size.width),
    y: toPixel(y, size.height)
  }
}

// Android KeyEvent KEYCODE_* values, including the common aliases agents use, plus the
// editing keys the emulator pane's keyboard sends.
const BUTTON_KEYCODES: Record<string, number> = {
  enter: 66,
  tab: 61,
  backspace: 67,
  forward_delete: 112,
  escape: 111,
  space: 62,
  dpad_up: 19,
  dpad_down: 20,
  dpad_left: 21,
  dpad_right: 22,
  move_home: 122,
  move_end: 123,
  page_up: 92,
  page_down: 93,
  home: 3,
  back: 4,
  recents: 187,
  app_switch: 187,
  recent: 187,
  overview: 187,
  power: 26,
  wake: 224,
  lock: 26,
  volume_up: 24,
  volup: 24,
  volume_down: 25,
  voldown: 25
}

export function androidButtonKeycode(name: string): number {
  const keycode = BUTTON_KEYCODES[name]
  if (keycode === undefined) {
    throw new EmulatorError('emulator_error', `Unknown Android hardware button: ${name}`)
  }
  return keycode
}

const EMULATOR_KEY_BUTTONS: Record<EmulatorKeyName, string> = {
  Backspace: 'backspace',
  Delete: 'forward_delete',
  Enter: 'enter',
  Tab: 'tab',
  Escape: 'escape',
  Space: 'space',
  ArrowUp: 'dpad_up',
  ArrowDown: 'dpad_down',
  ArrowLeft: 'dpad_left',
  ArrowRight: 'dpad_right',
  Home: 'move_home',
  End: 'move_end',
  PageUp: 'page_up',
  PageDown: 'page_down'
}

export function androidButtonNameForKey(key: EmulatorKeyName): string {
  return EMULATOR_KEY_BUTTONS[key]
}
