import type { ServeSimConfig } from '../streaming/serve-sim-config'
import {
  nextEmulatorOrientation,
  type EmulatorPlatform,
  type EmulatorRotateDirection
} from './emulator-rotation'

type Orientation = ServeSimConfig['orientation']

export function createRotationSession() {
  let orientation: Orientation = 'portrait'
  let hasConfirmedDuoOrientation = false
  let latest: ServeSimConfig | undefined
  let displayed: ServeSimConfig | null = null
  let queue = Promise.resolve()

  function report(config: ServeSimConfig): ServeSimConfig {
    latest = config
    const view = config.hingeDegrees !== undefined ? config.duoViewOrientation : undefined
    // serve-sim initially reports portrait without reading the device.
    if (view && view !== 'portrait') {
      hasConfirmedDuoOrientation = true
    }
    orientation = (hasConfirmedDuoOrientation && view) || config.orientation
    displayed =
      view && !hasConfirmedDuoOrientation ? { ...config, duoViewOrientation: undefined } : config
    return displayed
  }

  function rotate(
    platform: EmulatorPlatform,
    direction: EmulatorRotateDirection | undefined,
    send: (target: Orientation) => Promise<void>
  ) {
    // Serialize clicks so a failed request never advances the next turn.
    const request = queue.then(async () => {
      const target = nextEmulatorOrientation(orientation, platform, direction)
      await send(target)
      // A report from the preceding turn may have arrived while this request was in flight.
      orientation = target
      if (latest?.hingeDegrees !== undefined) {
        hasConfirmedDuoOrientation = true
        if (latest.duoViewOrientation === target) {
          displayed = latest
        }
      }
      return target
    })
    queue = request.then(
      () => {},
      () => {}
    )
    return request
  }

  return { report, rotate, getDisplayConfig: () => displayed }
}
