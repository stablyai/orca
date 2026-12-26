import type { EmulatorStreamOrientation, StreamSize } from '../frame/emulator-device-frame-layout'

export type EmulatorRotateDirection = 'left' | 'right'

export type EmulatorPlatform = 'ios' | 'android'

// Android's order. iOS names landscape after the interface, so its landscape_left is a clockwise turn.
const CLOCKWISE: readonly EmulatorStreamOrientation[] = [
  'portrait',
  'landscape_right',
  'portrait_upside_down',
  'landscape_left'
]

/** A quarter turn, or with no direction the portrait/landscape toggle. */
export function nextEmulatorOrientation(
  current: EmulatorStreamOrientation,
  platform: EmulatorPlatform,
  direction?: EmulatorRotateDirection
): EmulatorStreamOrientation {
  if (!direction) {
    return isLandscapeOrientation(current) ? 'portrait' : 'landscape_left'
  }
  const step = (direction === 'right') === (platform === 'android') ? 1 : 3
  return CLOCKWISE[(CLOCKWISE.indexOf(current) + step) % CLOCKWISE.length]
}

/** A display's likely orientation before anyone has turned it. */
export function startingEmulatorOrientation(
  displaySize: StreamSize | null
): EmulatorStreamOrientation {
  return displaySize && displaySize.width > displaySize.height ? 'landscape_left' : 'portrait'
}

export function isLandscapeOrientation(orientation: EmulatorStreamOrientation): boolean {
  return orientation === 'landscape_left' || orientation === 'landscape_right'
}
