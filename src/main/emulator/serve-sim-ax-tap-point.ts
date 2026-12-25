import { EmulatorError } from './emulator-errors'
import type { AxOrientation } from './serve-sim-ax-normalization'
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
  const deviceOrientation = await readSimulatorOrientation(udid).catch(() => null)
  const mapped = mapAxPointToDevice(point, appOrientation, deviceOrientation)
  if (!mapped) {
    throw new EmulatorError(
      'emulator_error',
      `Nothing was tapped: the app is drawn ${appOrientation} and Orca cannot tell which way the simulator is turned. Run \`orca emulator rotate ${appOrientation === 'landscape' ? 'landscape_left' : 'portrait'}\` and retry.`
    )
  }
  return mapped
}
