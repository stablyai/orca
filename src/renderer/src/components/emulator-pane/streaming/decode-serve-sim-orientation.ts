import { RotateOrientation } from '../../../../../shared/rpc-contract/emulator/emulator-params'
import type { EmulatorStreamOrientation } from '../frame/emulator-device-frame-layout'

const SERVE_SIM_CONFIG_MESSAGE_TAG = 130

// serve-sim pushes {width, height, orientation} on connect and on every rotate, fold or resize.
export function decodeServeSimOrientation(data: unknown): EmulatorStreamOrientation | undefined {
  if (!(data instanceof ArrayBuffer)) {
    return undefined
  }
  const bytes = new Uint8Array(data)
  if (bytes[0] !== SERVE_SIM_CONFIG_MESSAGE_TAG) {
    return undefined
  }
  try {
    const config: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(1)))
    const orientation =
      typeof config === 'object' && config !== null && 'orientation' in config
        ? RotateOrientation.safeParse(config.orientation)
        : undefined
    return orientation?.success ? orientation.data : undefined
  } catch {
    return undefined
  }
}
