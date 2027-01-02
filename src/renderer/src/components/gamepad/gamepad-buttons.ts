// Indexes of the W3C "standard" gamepad mapping.
export const BUTTON = {
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  leftBumper: 4,
  rightBumper: 5,
  leftTrigger: 6,
  rightTrigger: 7,
  rightStick: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15
} as const

// Chromium calls a trigger pressed at a light touch.
const PRESSED_VALUE = 0.5
const REPEAT_DELAY_MS = 400

export type GamepadButtons = {
  /** Takes the state of one frame; a missing pad releases everything. */
  read: (pad: Gamepad | null) => void
  anyHeld: () => boolean
  held: (button: number) => boolean
  pressed: (button: number) => boolean
  /** True on the press and, while it is held, on every repeat. */
  fires: (button: number, now: number, every: number) => boolean
  stopRepeat: () => void
}

export function createGamepadButtons(): GamepadButtons {
  let current: readonly boolean[] = []
  let before: readonly boolean[] = []
  let repeat: { button: number; at: number } | null = null
  const held = (button: number): boolean => current[button] === true
  const pressed = (button: number): boolean => held(button) && !before[button]
  return {
    read: (pad) => {
      before = current
      current = pad?.buttons.map(({ value }) => value > PRESSED_VALUE) ?? []
    },
    anyHeld: () => current.some(Boolean),
    held,
    pressed,
    fires: (button, now, every) => {
      if (pressed(button)) {
        repeat = { button, at: now + REPEAT_DELAY_MS }
        return true
      }
      if (held(button) && repeat?.button === button && now >= repeat.at) {
        repeat.at = now + every
        return true
      }
      return false
    },
    stopRepeat: () => {
      repeat = null
    }
  }
}
