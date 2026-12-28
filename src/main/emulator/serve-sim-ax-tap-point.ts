import { EmulatorError } from './emulator-errors'
import type { AxOrientation } from './serve-sim-ax-normalization'
import { runSimctl } from './simctl-command'
import { readSimulatorOrientation, type SimulatorOrientation } from './simulator-orientation'

type Point = { x: number; y: number }

/**
 * Maps a point of an app drawn portrait or landscape to the portrait frame serve-sim taps use, or
 * null when the device's rotation does not say which way the app is turned.
 */
export function mapAxPointToDevice(
  { x, y }: Point,
  appOrientation: AxOrientation,
  deviceOrientation: SimulatorOrientation | null
): Point | null {
  if (deviceOrientation === 'landscape_left' || deviceOrientation === 'landscape_right') {
    // The Home Screen and portrait-only apps stay portrait on a turned device.
    if (appOrientation === 'portrait') {
      return { x, y }
    }
    return deviceOrientation === 'landscape_left' ? { x: y, y: 1 - x } : { x: 1 - y, y: x }
  }
  return deviceOrientation === 'portrait' && appOrientation === 'portrait' ? { x, y } : null
}

export async function deviceTapPointForAxPoint(
  point: Point,
  appOrientation: AxOrientation,
  udid: string
): Promise<Point> {
  // iOS's own value: the helper's goes stale when something other than Orca turns the simulator.
  let deviceOrientation = await readSimulatorOrientation(udid).catch(() => null)
  if (appOrientation === 'landscape' && deviceOrientation === 'portrait') {
    deviceOrientation = await readInnerDisplayOrientation(udid).catch(() => null)
  }
  const mapped = mapAxPointToDevice(point, appOrientation, deviceOrientation)
  if (!mapped) {
    throw new EmulatorError(
      'emulator_error',
      `Nothing was tapped: the app is drawn ${appOrientation} and Orca cannot tell which way the simulator is turned. Run \`orca emulator rotate ${appOrientation === 'landscape' ? 'landscape_left' : 'portrait'}\` and retry.`
    )
  }
  return mapped
}

// Unfolding a Duo can rotate the inner display without changing backboardd.rawOrientation.
async function readInnerDisplayOrientation(udid: string): Promise<SimulatorOrientation | null> {
  const ports = await runSimctl(['io', udid, 'enumerate'], 5_000)
  const inner = ports
    .split(/^[ \t]*\(\d+\)/m)
    .find((block) => /Device Name: primary-1\s*$/m.test(block))
  const side = inner?.match(/UI Orientation: Landscape (Left|Right)/)?.[1]
  if (!side) {
    return null
  }
  return side === 'Left' ? 'landscape_left' : 'landscape_right'
}
