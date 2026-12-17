import { EmulatorError } from '../emulator-errors'
import type { EmulatorGesturePoint } from '../emulator-gesture-sender'

// Translates Orca's normalized emulator input into Xcode's DeviceInteractionSynthesize command language.

export type XcodeScreenSize = { width: number; height: number }

const GESTURE_STEP_SECONDS = 0.05

function toPoint(x: number, y: number, screen: XcodeScreenSize): string {
  const clamp = (value: number): number => Math.min(1, Math.max(0, value))
  const round = (value: number): number => Math.round(value * 10) / 10
  return `${round(clamp(x) * screen.width)} ${round(clamp(y) * screen.height)}`
}

export function xcodeTapCommand(x: number, y: number, screen: XcodeScreenSize): string {
  return `t ${toPoint(x, y, screen)}`
}

export function xcodeGestureCommand(
  points: EmulatorGesturePoint[],
  screen: XcodeScreenSize
): string {
  if (points.length === 0) {
    throw new EmulatorError('emulator_error', 'A gesture needs at least one point')
  }
  const keyframes = points.map((point) => `[${toPoint(point.x, point.y, screen)}]`)
  // Each duration is the travel time to the next keyframe; the last one is the hold before lifting.
  return `mt ${keyframes.map((frame, index) => `${frame} ${index === keyframes.length - 1 ? 0 : GESTURE_STEP_SECONDS}`).join(' ')}`
}

// `kbd` takes the rest of the line verbatim and decodes \u{XXXX}, so escape every character it could misread.
export function xcodeTypeCommand(text: string): string {
  let escaped = ''
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    escaped +=
      code < 0x20 || code === 0x7f || char === '\\'
        ? `\\u{${code.toString(16).toUpperCase().padStart(4, '0')}}`
        : char
  }
  return `sender keyboard kbd ${escaped}`
}

const BUTTON_COMMANDS: Record<string, string> = {
  home: 'b h',
  swipe_home: 'b h',
  app_switcher: 'b h b h',
  side_button: 'b p',
  lock: 'b p',
  power: 'b p',
  volume_up: 'b u',
  volume_down: 'b d'
}

export function xcodeButtonCommand(name: string): string {
  const command = BUTTON_COMMANDS[name.trim().toLowerCase()]
  if (!command) {
    throw new EmulatorError(
      'emulator_unsupported',
      `Button "${name}" is not available while Xcode's Device Hub drives this simulator. Use one of: ${Object.keys(BUTTON_COMMANDS).join(', ')}.`
    )
  }
  return command
}

const ORIENTATIONS: Record<string, string> = {
  portrait: 'portrait',
  portrait_upside_down: 'portraitUpsideDown',
  landscape_left: 'landscapeLeft',
  landscape_right: 'landscapeRight'
}

export function xcodeRotateCommand(orientation: string): string {
  const key = orientation
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[-\s]/g, '_')
    .toLowerCase()
  const target = ORIENTATIONS[key]
  if (!target) {
    throw new EmulatorError(
      'emulator_unsupported',
      `Orientation "${orientation}" is not one of: ${Object.keys(ORIENTATIONS).join(', ')}.`
    )
  }
  return `orientation ${target}`
}

// Xcode reports frames in points; the first Window line spans the whole screen.
const WINDOW_FRAME_RE = /^\s*Window, \{\{[-\d.]+, [-\d.]+\}, \{([\d.]+), ([\d.]+)\}\}/m

export function parseXcodeScreenSize(hierarchy: string): XcodeScreenSize | null {
  const match = WINDOW_FRAME_RE.exec(hierarchy)
  if (!match) {
    return null
  }
  const width = Number(match[1])
  const height = Number(match[2])
  return width > 0 && height > 0 ? { width, height } : null
}
