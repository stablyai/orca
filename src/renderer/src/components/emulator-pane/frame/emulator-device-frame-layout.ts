import type { ServeSimConfig } from '../streaming/serve-sim-config'

export type DeviceFrameKind = 'phone' | 'tablet'

/** Whose body is drawn around the screen; `none` draws the screen alone. */
export type DeviceFrameStyle = 'ios' | 'android' | 'none'

export type StreamSize = {
  width: number
  height: number
}

// The UI orientation serve-sim reports; its frames stay in the raw panel's portrait layout.
export type EmulatorStreamOrientation = ServeSimConfig['orientation']

export type EmulatorDeviceVisualOrientation = 'portrait' | 'landscape'

export type PaneSize = {
  width: number
  height: number
}

export type DeviceFrameLayout = {
  kind: DeviceFrameKind
  style: DeviceFrameStyle
  width: number
  height: number
  shellWidth: number
  shellHeight: number
  hardwareOutset: number
  bezel: number
  outerRadius: number
  innerRadius: number
  sideButtonThickness: number
}

export type VisualStreamGeometry = {
  aspectRatio: number
  homeRotation?: VisualStreamGeometry['streamRotation']
  size: StreamSize | null
  streamRotation: -90 | 0 | 90 | 180
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))
const FIT_MARGIN_PX = 0.5

export function resolveDeviceFrameKind(
  deviceName: string | undefined,
  screenAspectRatio: number
): DeviceFrameKind {
  if (deviceName && /ipad/i.test(deviceName)) {
    return 'tablet'
  }
  if (deviceName && /iphone/i.test(deviceName)) {
    return 'phone'
  }
  return screenAspectRatio > 0.62 && screenAspectRatio < 1.62 ? 'tablet' : 'phone'
}

const orientationDegrees = {
  portrait: 0,
  landscape_left: 90,
  portrait_upside_down: 180,
  landscape_right: -90
} as const

// The inner panel is mounted a quarter turn clockwise relative to the cover.
const innerDegrees = {
  landscape_left: 180,
  portrait_upside_down: -90,
  landscape_right: 0
} as const

function duoRotation(
  size: StreamSize,
  hinge: number,
  view: keyof typeof innerDegrees
): VisualStreamGeometry['streamRotation'] {
  // The hinge can cross 90° before the video switches panels. H.264 can round odd dimensions.
  const inner = Math.abs(size.width - 2007) <= 1 && Math.abs(size.height - 2853) <= 1
  const cover = size.width === 1398 && size.height === 2034
  return inner || (!cover && hinge >= 90) ? innerDegrees[view] : orientationDegrees[view]
}

export function resolveVisualStreamGeometry(
  streamSize: StreamSize | null,
  visualOrientation: EmulatorDeviceVisualOrientation,
  config?: ServeSimConfig | null
): VisualStreamGeometry {
  if (streamSize && config) {
    const { width, height } = streamSize
    const { orientation: reportedOrientation, hingeDegrees, duoViewOrientation } = config
    // serve-sim starts the Duo view at 'portrait' without reading the device, so only a turned view is trusted.
    const shouldUseDuoView =
      hingeDegrees !== undefined &&
      duoViewOrientation !== undefined &&
      duoViewOrientation !== 'portrait'
    // Landscape-sized frames already carry upright pixels, matching serve-sim's own preview.
    const streamRotation = shouldUseDuoView
      ? duoRotation(streamSize, hingeDegrees, duoViewOrientation)
      : reportedOrientation === 'portrait_upside_down'
        ? 180
        : width <= height && reportedOrientation === 'landscape_left'
          ? 90
          : width <= height && reportedOrientation === 'landscape_right'
            ? -90
            : 0
    const quarterTurn = Math.abs(streamRotation) === 90
    const size = quarterTurn ? { width: height, height: width } : { width, height }
    // A locked app keeps the home indicator on its UI bottom even when the device turns.
    const homeRotation = shouldUseDuoView ? orientationDegrees[reportedOrientation] : streamRotation
    return { aspectRatio: size.width / size.height, size, streamRotation, homeRotation }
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

function measureChrome(screenSize: PaneSize, kind: DeviceFrameKind, style: DeviceFrameStyle) {
  if (style === 'none') {
    return { bezel: 0, hardwareOutset: 0, sideButtonThickness: 0 }
  }
  const shortSide = Math.min(screenSize.width, screenSize.height)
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
  kind: DeviceFrameKind,
  style: DeviceFrameStyle
) {
  if (style === 'none') {
    return { outerRadius: 0, innerRadius: 0 }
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
  kind: DeviceFrameKind,
  style: DeviceFrameStyle
): DeviceFrameLayout | null {
  if (!paneSize || paneSize.width <= 0 || paneSize.height <= 0 || screenAspectRatio <= 0) {
    return null
  }

  let screenSize = fitScreenToPane(paneSize, screenAspectRatio)
  for (let index = 0; index < 4; index += 1) {
    if (!screenSize) {
      return null
    }
    const chrome = measureChrome(screenSize, kind, style)
    // Leave room for fractional aspect-ratio rounding or split panes clip sub-pixel hardware edges.
    const availableWidth = Math.max(
      1,
      paneSize.width - chrome.hardwareOutset * 2 - chrome.bezel * 2 - FIT_MARGIN_PX
    )
    const availableHeight = Math.max(1, paneSize.height - chrome.bezel * 2 - FIT_MARGIN_PX)
    screenSize = fitScreenToPane(
      {
        width: availableWidth,
        height: availableHeight
      },
      screenAspectRatio
    )
  }

  if (!screenSize) {
    return null
  }

  const { bezel, hardwareOutset, sideButtonThickness } = measureChrome(screenSize, kind, style)
  const shellWidth = screenSize.width + bezel * 2
  const shellHeight = screenSize.height + bezel * 2
  const shortSide = Math.min(screenSize.width, screenSize.height)
  const { outerRadius, innerRadius } = measureCorners(shortSide, bezel, kind, style)

  return {
    kind,
    style,
    width: shellWidth + hardwareOutset * 2,
    height: shellHeight,
    shellWidth,
    shellHeight,
    hardwareOutset,
    bezel,
    outerRadius,
    innerRadius,
    sideButtonThickness
  }
}
