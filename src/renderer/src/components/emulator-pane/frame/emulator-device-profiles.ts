export type DeviceFrameKind = 'phone' | 'tablet' | 'watch'

/** A HID usage the guest takes as a hardware button, as Xcode's DeviceKit chrome sends it. */
type DeviceHardwareUsage = { page: number; usage: number }

type DeviceHardwareControlId = 'digital-crown' | 'side-button' | 'action-button'

export type DeviceHardwareControl = {
  id: DeviceHardwareControlId
  edge: 'left' | 'right'
  /** Center and length along the edge, as fractions of the body's height. */
  center: number
  length: number
  /** How far the cap stands out of the body, as a fraction of the screen's short side. */
  depth: number
  press: DeviceHardwareUsage
  /** Wheel over it turns the Digital Crown. */
  rotates?: boolean
  accent?: boolean
}

export type DeviceFrameProfile = {
  kind: DeviceFrameKind
  /** Body edge and corner radius around the screen, as fractions of its short side. */
  bezel?: number
  outerRadius?: number
  /** The display's own corner radius; defaults to the body's minus the bezel. */
  innerRadius?: number
  /** Black glass rim between the display and the case, and its corner radius. */
  glass?: { border: number; radius: number }
  /** Case color; the default is a black body. */
  finish?: 'titanium'
  /** Raised case section the right-edge controls sit in, sized like a control. */
  guard?: { center: number; length: number; depth: number }
  /** Screen width / height before the first frame arrives. */
  screenAspectRatio?: number
  controls: readonly DeviceHardwareControl[]
}

const CROWN_PRESS: DeviceHardwareUsage = { page: 0x0c, usage: 0x40 }
const SIDE_BUTTON_PRESS: DeviceHardwareUsage = { page: 0x0c, usage: 0x95 }
const ULTRA_ACTION_PRESS: DeviceHardwareUsage = { page: 0xff01, usage: 0x200 }

// Proportions come from Xcode's DeviceKit chrome (watch5b/watch5s, watch2b, watch6).
const WATCH_CONTROLS: readonly DeviceHardwareControl[] = [
  {
    id: 'digital-crown',
    edge: 'right',
    center: 0.3,
    length: 0.16,
    depth: 0.055,
    press: CROWN_PRESS,
    rotates: true
  },
  {
    id: 'side-button',
    edge: 'right',
    center: 0.63,
    length: 0.21,
    depth: 0.02,
    press: SIDE_BUTTON_PRESS
  }
]

const SERIES_WATCH: DeviceFrameProfile = {
  kind: 'watch',
  bezel: 0.11,
  outerRadius: 0.35,
  screenAspectRatio: 416 / 496,
  controls: WATCH_CONTROLS
}

const SE_WATCH: DeviceFrameProfile = {
  ...SERIES_WATCH,
  bezel: 0.15,
  outerRadius: 0.33,
  innerRadius: 0.2,
  screenAspectRatio: 368 / 448
}

// Measured from a front photo of a natural titanium Ultra.
const ULTRA_WATCH: DeviceFrameProfile = {
  kind: 'watch',
  bezel: 0.146,
  outerRadius: 0.41,
  innerRadius: 0.27,
  glass: { border: 0.06, radius: 0.336 },
  finish: 'titanium',
  guard: { center: 0.505, length: 0.565, depth: 0.05 },
  screenAspectRatio: 422 / 514,
  controls: [
    {
      id: 'digital-crown',
      edge: 'right',
      center: 0.37,
      length: 0.17,
      depth: 0.075,
      press: CROWN_PRESS,
      rotates: true
    },
    {
      id: 'side-button',
      edge: 'right',
      center: 0.645,
      length: 0.2,
      depth: 0.063,
      press: SIDE_BUTTON_PRESS
    },
    {
      id: 'action-button',
      edge: 'left',
      center: 0.57,
      length: 0.28,
      depth: 0.018,
      press: ULTRA_ACTION_PRESS,
      accent: true
    }
  ]
}

const PHONE: DeviceFrameProfile = { kind: 'phone', controls: [] }
const TABLET: DeviceFrameProfile = { kind: 'tablet', controls: [] }

/** First match wins, so add an exact model above its family. */
const NAMED_PROFILES: readonly (readonly [RegExp, DeviceFrameProfile])[] = [
  [/apple watch ultra/i, ULTRA_WATCH],
  // `se\b`, or "Series" would match too.
  [/apple watch se\b/i, SE_WATCH],
  [/apple watch/i, SERIES_WATCH],
  [/ipad/i, TABLET],
  [/iphone/i, PHONE]
]

/** The profile a simulator's name or runtime pins down; null leaves it to the screen's shape. */
export function resolveNamedDeviceProfile(
  deviceName: string | undefined,
  runtime?: string
): DeviceFrameProfile | null {
  // A renamed device keeps its runtime: watchOS picks only watch bodies, any other runtime never one.
  const watchOS = runtime ? /watchos/i.test(runtime) : undefined
  const named = deviceName
    ? NAMED_PROFILES.find(
        ([pattern, profile]) =>
          (watchOS === undefined || watchOS === (profile.kind === 'watch')) &&
          pattern.test(deviceName)
      )
    : null
  return named?.[1] ?? (watchOS ? SERIES_WATCH : null)
}

export function resolveDeviceFrameProfile(
  deviceName: string | undefined,
  runtime: string | undefined,
  screenAspectRatio: number
): DeviceFrameProfile {
  return (
    resolveNamedDeviceProfile(deviceName, runtime) ??
    (screenAspectRatio > 0.62 && screenAspectRatio < 1.62 ? TABLET : PHONE)
  )
}
