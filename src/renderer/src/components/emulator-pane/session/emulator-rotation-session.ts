import type { ServeSimConfig } from '../streaming/serve-sim-config'
import {
  nextEmulatorOrientation,
  type EmulatorPlatform,
  type EmulatorRotateDirection
} from './emulator-rotation'

type Orientation = ServeSimConfig['orientation']

export function createRotationSession() {
  let orientation: Orientation = 'portrait'
  let turned = false
  let latest: ServeSimConfig | undefined
  let queue = Promise.resolve()

  function report(config: ServeSimConfig): ServeSimConfig {
    latest = config
    const view = config.hingeDegrees !== undefined ? config.duoViewOrientation : undefined
    // serve-sim initially reports portrait without reading the device.
    if (view && view !== 'portrait') {
      turned = true
    }
    orientation = (turned && view) || config.orientation
    return view && !turned ? { ...config, duoViewOrientation: undefined } : config
  }

  function rotate(
    platform: EmulatorPlatform,
    direction: EmulatorRotateDirection | undefined,
    send: (target: Orientation) => Promise<void>
  ) {
    // Serialize clicks so a failed request never advances the next turn.
    const request = queue.then(async () => {
      const previous = latest
      const target = nextEmulatorOrientation(orientation, platform, direction)
      await send(target)
      if (previous?.hingeDegrees !== undefined) {
        turned = true
      }
      if (latest === previous || (turned && latest?.duoViewOrientation === target)) {
        orientation = target
      }
      return target
    })
    queue = request.then(
      () => {},
      () => {}
    )
    return request
  }

  return { report, rotate }
}
