import { emulatorCodedMessage } from '../../../shared/emulator/emulator-failure-copy'
import type { AndroidSdkPaths } from '../android/android-sdk-discovery'
import { emulatorErrorCodedMessage } from '../emulator-errors'
import type { BackendAvailability, EmulatorDevice } from './emulator-backend'

export async function checkAndroidAvailability(
  sdk: AndroidSdkPaths | null,
  listDevices: () => Promise<EmulatorDevice[]>
): Promise<BackendAvailability> {
  if (!sdk) {
    return { available: false, devices: [], ...emulatorCodedMessage('androidSdkMissing') }
  }
  const sdkPath = sdk.sdkRoot ?? sdk.adb
  let devices: EmulatorDevice[] = []
  try {
    devices = await listDevices()
  } catch (error) {
    return {
      available: false,
      devices: [],
      ...emulatorErrorCodedMessage(error, 'adbUnavailable'),
      sdkPath
    }
  }
  if (devices.length === 0) {
    return { available: false, devices, ...emulatorCodedMessage('noAndroidDevices'), sdkPath }
  }
  return { available: true, devices, message: 'Ready', sdkPath }
}
