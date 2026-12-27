import { readAvdConfig } from './android-avd-config'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import type { AndroidCommandRunner } from './android-command-runner'
import type { EmulatorDevice } from '../backends/emulator-backend'

export async function readAndroidDeviceSystemMetadata(
  device: EmulatorDevice,
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths
): Promise<Pick<EmulatorDevice, 'osVersion' | 'apiLevel'>> {
  if (device.state === 'booted') {
    const result = await runner(sdk.adb, ['-s', device.id, 'shell', 'getprop'], { timeoutMs: 5000 })
    if (result.code !== 0) {
      return {}
    }
    const osVersion = result.stdout.match(/\[ro\.build\.version\.release\]: \[([^\]]+)\]/)?.[1]
    const apiLevel = result.stdout.match(/\[ro\.build\.version\.sdk\]: \[([^\]]+)\]/)?.[1]
    return { osVersion, apiLevel }
  }
  if (device.detail !== 'avd' || /[\\/]/.test(device.id)) {
    return {}
  }
  const image = (await readAvdConfig(device.id))?.get('image.sysdir.1')
  const apiLevel = image?.match(/(?:^|[/\\])android-([^/\\]+)[/\\]/)?.[1]
  if (!image) {
    return {}
  }
  return { apiLevel }
}
