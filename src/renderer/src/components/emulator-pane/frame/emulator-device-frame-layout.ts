import type { z } from 'zod'
import type { RotateOrientation } from '../../../../../shared/rpc-contract/emulator/emulator-params'
import type { DeviceFrameKind, DeviceFrameProfile } from './emulator-device-profiles'

/** Whose body is drawn around the screen; `none` draws the screen alone. */
export type DeviceFrameStyle = 'ios' | 'android' | 'none'

export type StreamSize = {
  width: number
  height: number
}

// The UI orientation serve-sim reports; its frames stay in the raw panel's portrait layout.
export type EmulatorStreamOrientation = z.infer<typeof RotateOrientation>

export type EmulatorDeviceVisualOrientation = 'portrait' | 'landscape'

export type PaneSize = {
  width: number
  height: number
}

export type DeviceFrameLayout = {
  kind: DeviceFrameKind
  style: DeviceFrameStyle
  profile: DeviceFrameProfile
  screenShortSide: number
  width: number
  height: number
  shellWidth: number
  shellHeight: number
  hardwareOutset: number
  bezel: number
  outerRadius: number
  innerRadius: number
  /** The black glass rim, inset from the body edge; null when the bezel is all body. */
  glass: { inset: number; radius: number } | null
  sideButtonThickness: number
}

export type VisualStreamGeometry = {
  aspectRatio: number
  size: StreamSize | null
  streamRotation: -90 | 0 | 90 | 180
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))
const FIT_MARGIN_PX = 0.5
const MAX_FIT_PASSES = 32
const FIT_SETTLED_PX = 0.01

export function resolveVisualStreamGeometry(
  streamSize: StreamSize | null,
  visualOrientation: EmulatorDeviceVisualOrientation,
  reportedOrientation?: EmulatorStreamOrientation | null
): VisualStreamGeometry {
  if (streamSize && reportedOrientation) {
    const { width, height } = streamSize
    // Landscape-sized frames already carry upright pixels, matching serve-sim's own preview.
    const streamRotation =
      reportedOrientation === 'portrait_upside_down'
        ? 180
        : width <= height && reportedOrientation === 'landscape_left'
          ? 90
          : width <= height && reportedOrientation === 'landscape_right'
            ? -90
            : 0
    const quarterTurn = Math.abs(streamRotation) === 90
    const size = quarterTurn ? { width: height, height: width } : { width, height }
    return { aspectRatio: size.width / size.height, size, streamRotation }
  }
  // The physical frame/input rect must follow successful rotation even when serve-sim retains the old canvas dimensions.
  const width = streamSize?.width ?? 9
  const height = streamSize?.height ?? 19
  const shortSide = Math.min(width, height)
  const longSide = Math.max(width, height)
  const visualSize =
    visualOrientation === 'landscape'
      ? { width: longSide, height: shortSide }
      : { width: shortSide, height: longSide }
  const streamIsLandscape = streamSize ? streamSize.width > streamSize.height : false
  const visualIsLandscape = visualOrientation === 'landscape'
  const streamRotation =
    streamSize && streamIsLandscape !== visualIsLandscape ? (visualIsLandscape ? 90 : -90) : 0
  return {
    aspectRatio: visualSize.width / visualSize.height,
    size: streamSize ? visualSize : null,
    streamRotation
  }
}

/** scrcpy frames are always upright, so their size, not the last Rotate request, is the orientation. */
export function resolveMirroredDisplayGeometry(
  streamSize: StreamSize | null,
  visualOrientation: EmulatorDeviceVisualOrientation
): VisualStreamGeometry {
  return streamSize
    ? { aspectRatio: streamSize.width / streamSize.height, size: streamSize, streamRotation: 0 }
    : resolveVisualStreamGeometry(null, visualOrientation)
}

function fitScreenToPane(paneSize: PaneSize | null, aspectRatio: number): PaneSize | null {
  if (!paneSize || paneSize.width <= 0 || paneSize.height <= 0 || aspectRatio <= 0) {
    return null
  }

  const paneAspectRatio = paneSize.width / paneSize.height
  if (paneAspectRatio > aspectRatio) {
    return {
      width: Math.max(1, paneSize.height * aspectRatio),
      height: paneSize.height
    }
  }

  return {
    width: paneSize.width,
    height: Math.max(1, paneSize.width / aspectRatio)
  }
}

function measureChrome(screenSize: PaneSize, profile: DeviceFrameProfile, style: DeviceFrameStyle) {
  if (style === 'none') {
    return { bezel: 0, hardwareOutset: 0, sideButtonThickness: 0 }
  }
  const { kind } = profile
  const shortSide = Math.min(screenSize.width, screenSize.height)
  if (kind === 'watch') {
    const deepest = Math.max(
      profile.guard?.depth ?? 0,
      ...profile.controls.map((control) => control.depth)
    )
    return {
      bezel: shortSide * (profile.bezel ?? 0.12),
      // Shallow caps still need a visible edge.
      hardwareOutset: deepest > 0 ? Math.max(4, shortSide * deepest) : 0,
      sideButtonThickness: 0
    }
  }
  const bezel = kind === 'phone' ? clamp(shortSide * 0.021, 7, 15) : clamp(shortSide * 0.026, 8, 22)
  const hardwareOutset = kind === 'phone' ? clamp(shortSide * 0.012, 3, 7) : 0
  const sideButtonThickness = kind === 'phone' ? clamp(shortSide * 0.01, 3, 6) : 0

  return {
    bezel,
    hardwareOutset,
    sideButtonThickness
  }
}

function measureCorners(
  shortSide: number,
  bezel: number,
  profile: DeviceFrameProfile,
  style: DeviceFrameStyle
) {
  if (style === 'none') {
    return { outerRadius: 0, innerRadius: 0 }
  }
  const { kind } = profile
  if (kind === 'watch') {
    const outerRadius = shortSide * (profile.outerRadius ?? 0.35)
    const innerRadius =
      profile.innerRadius === undefined
        ? Math.max(0, outerRadius - bezel)
        : shortSide * profile.innerRadius
    return { outerRadius, innerRadius }
  }
  if (kind === 'tablet') {
    const outerRadius = clamp(shortSide * 0.065, 24, 56)
    return { outerRadius, innerRadius: clamp(outerRadius - bezel * 0.7, 18, 48) }
  }
  if (style === 'android') {
    const outerRadius = clamp(shortSide * 0.085, 26, 60)
    return { outerRadius, innerRadius: clamp(outerRadius - bezel, 16, 50) }
  }
  const outerRadius = clamp(shortSide * 0.135, 44, 92)
  return { outerRadius, innerRadius: clamp(outerRadius - bezel, 34, 82) }
}

export function fitDeviceFrameToPane(
  paneSize: PaneSize | null,
  screenAspectRatio: number,
  profile: DeviceFrameProfile,
  style: DeviceFrameStyle
): DeviceFrameLayout | null {
  if (!paneSize || paneSize.width <= 0 || paneSize.height <= 0 || screenAspectRatio <= 0) {
    return null
  }

  let screenSize = fitScreenToPane(paneSize, screenAspectRatio)
  // Chrome that grows with the screen (a watch's is ~45% of it) needs more passes than a phone's to settle inside the pane.
  for (let index = 0; index < MAX_FIT_PASSES; index += 1) {
    if (!screenSize) {
      return null
    }
    const chrome = measureChrome(screenSize, profile, style)
    // Leave room for fractional aspect-ratio rounding or split panes clip sub-pixel hardware edges.
    const availableWidth = Math.max(
      1,
      paneSize.width - chrome.hardwareOutset * 2 - chrome.bezel * 2 - FIT_MARGIN_PX
    )
    const availableHeight = Math.max(1, paneSize.height - chrome.bezel * 2 - FIT_MARGIN_PX)
    const next = fitScreenToPane(
      {
        width: availableWidth,
        height: availableHeight
      },
      screenAspectRatio
    )
    const settled = next !== null && Math.abs(next.width - screenSize.width) < FIT_SETTLED_PX
    screenSize = next
    if (settled) {
      break
    }
  }

  if (!screenSize) {
    return null
  }

  const { bezel, hardwareOutset, sideButtonThickness } = measureChrome(screenSize, profile, style)
  const shellWidth = screenSize.width + bezel * 2
  const shellHeight = screenSize.height + bezel * 2
  const shortSide = Math.min(screenSize.width, screenSize.height)
  const { outerRadius, innerRadius } = measureCorners(shortSide, bezel, profile, style)
  const glass =
    profile.glass && style !== 'none'
      ? {
          inset: Math.max(0, bezel - shortSide * profile.glass.border),
          radius: shortSide * profile.glass.radius
        }
      : null

  return {
    kind: profile.kind,
    style,
    profile,
    screenShortSide: shortSide,
    width: shellWidth + hardwareOutset * 2,
    height: shellHeight,
    shellWidth,
    shellHeight,
    hardwareOutset,
    bezel,
    outerRadius,
    innerRadius,
    glass,
    sideButtonThickness
  }
}
