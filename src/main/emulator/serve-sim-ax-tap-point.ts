import { getMainHttpClient } from '../network/http-client'
import { EmulatorError } from './emulator-errors'
import type { AxOrientation } from './serve-sim-ax-normalization'

type Point = { x: number; y: number }

const CONFIG_TIMEOUT_MS = 2_000

/**
 * Maps a point of an app drawn portrait or landscape to the portrait frame serve-sim taps use, or
 * null when the device's rotation does not say which way the app is turned.
 */
export function mapAxPointToDevice(
  { x, y }: Point,
  appOrientation: AxOrientation,
  deviceOrientation: unknown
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
  wsUrl: string | null
): Promise<Point> {
  const mapped = mapAxPointToDevice(point, appOrientation, await readDeviceOrientation(wsUrl))
  if (!mapped) {
    throw new EmulatorError(
      'emulator_error',
      `Nothing was tapped: the app is drawn ${appOrientation} and Orca cannot tell which way the simulator is turned. Run \`orca emulator rotate ${appOrientation === 'landscape' ? 'landscape_left' : 'portrait'}\` and retry.`
    )
  }
  return mapped
}

async function readDeviceOrientation(wsUrl: string | null): Promise<unknown> {
  if (!wsUrl) {
    throw new EmulatorError('emulator_no_active', 'No active emulator stream for this tap')
  }
  try {
    const configUrl = wsUrl.replace(/^ws/, 'http').replace(/\/ws$/, '/config')
    const response = await getMainHttpClient().fetch(configUrl, {
      signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS)
    })
    const config: unknown = await response.json()
    return config && typeof config === 'object' && 'orientation' in config
      ? config.orientation
      : null
  } catch {
    return null
  }
}
