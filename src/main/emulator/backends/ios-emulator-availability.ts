import type { BackendAvailability, EmulatorDevice } from './emulator-backend'

/** Whether simctl lists a simulator and serve-sim runs. */
export async function checkIosToolsAvailability(tools: {
  listDevices(): Promise<EmulatorDevice[]>
  checkServeSimAvailable(): Promise<void>
}): Promise<BackendAvailability> {
  let devices: EmulatorDevice[] = []
  try {
    devices = await tools.listDevices()
  } catch (error) {
    return {
      available: false,
      devices: [],
      message: error instanceof Error ? error.message : 'xcrun simctl is unavailable.'
    }
  }
  if (devices.length === 0) {
    return {
      available: false,
      devices,
      message: 'No iOS simulators found. Add one in Xcode Settings > Platforms.'
    }
  }
  try {
    await tools.checkServeSimAvailable()
  } catch (error) {
    return {
      available: false,
      devices,
      message: error instanceof Error ? error.message : 'serve-sim is unavailable.'
    }
  }
  return { available: true, devices, message: 'Ready' }
}
