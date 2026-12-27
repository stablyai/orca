import { readAndroidDeviceSystemMetadata } from './android-device-system-metadata'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { adbDevicesArgs, parseAdbDevices, type AndroidAdbDevice } from './adb-devices'
import { listAvdsArgs, parseAvdList } from './avd-manager'
import type { EmulatorDevice } from '../backends/emulator-backend'

export async function listRunningAdbDevices(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths
): Promise<AndroidAdbDevice[]> {
  const result = await runner(sdk.adb, adbDevicesArgs)
  return parseAdbDevices(result.stdout).filter((device) => device.state === 'device')
}

/** Every adb state, including emulators still booting ("offline"). Null when adb fails, so a
 * failed census never reads as every device gone. */
export async function listConfirmedAdbDevices(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  timeoutMs?: number
): Promise<AndroidAdbDevice[] | null> {
  const result = await runner(sdk.adb, adbDevicesArgs, { timeoutMs })
  return result.code === 0 ? parseAdbDevices(result.stdout) : null
}

export async function listConfirmedAdbSerials(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths
): Promise<string[] | null> {
  return (await listConfirmedAdbDevices(runner, sdk))?.map((device) => device.serial) ?? null
}

export async function resolveRunningAvdNames(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  running: AndroidAdbDevice[],
  timeoutMs?: number
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  await Promise.all(
    running
      .filter((device) => device.isEmulator)
      .map(async (device) => {
        const out = await runner(sdk.adb, ['-s', device.serial, 'emu', 'avd', 'name'], {
          timeoutMs
        })
        const name = out.code === 0 ? firstNonStatusLine(out.stdout) : null
        if (name) {
          names.set(device.serial, name)
        }
      })
  )
  return names
}

export async function findRunningAvdSerial(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  avdName: string,
  devices: AndroidAdbDevice[]
): Promise<string | null> {
  const names = await resolveRunningAvdNames(runner, sdk, devices)
  for (const [serial, name] of names) {
    if (name === avdName) {
      return serial
    }
  }
  return null
}

/** The adb serial of a running device, named by its serial or by its AVD. */
export async function findRunningSerial(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  deviceOrName: string
): Promise<string | null> {
  const running = await listRunningAdbDevices(runner, sdk)
  return running.some((device) => device.serial === deviceOrName)
    ? deviceOrName
    : findRunningAvdSerial(runner, sdk, deviceOrName, running)
}

export async function listAndroidDevices(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  options: { includeSystemMetadata?: boolean } = {}
): Promise<EmulatorDevice[]> {
  const [running, avds] = await Promise.all([
    listRunningAdbDevices(runner, sdk),
    listAvdNames(runner, sdk)
  ])
  const runningAvdBySerial = await resolveRunningAvdNames(runner, sdk, running)
  const devices = mergeAndroidDevices(running, avds, runningAvdBySerial)
  if (options.includeSystemMetadata === false) {
    return devices
  }
  return Promise.all(
    devices.map(async (device) => ({
      ...device,
      ...(await readAndroidDeviceSystemMetadata(device, runner, sdk).catch(() => ({})))
    }))
  )
}

export async function listAvdNames(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths
): Promise<string[]> {
  return sdk.emulator ? parseAvdList((await runner(sdk.emulator, listAvdsArgs)).stdout) : []
}

// adb appends an OK status after the AVD name.
function firstNonStatusLine(stdout: string): string | null {
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (line !== '' && line !== 'OK') {
      return line
    }
  }
  return null
}

export function mergeAndroidDevices(
  running: AndroidAdbDevice[],
  avds: string[],
  runningAvdBySerial: Map<string, string>
): EmulatorDevice[] {
  const devices: EmulatorDevice[] = []
  const bootedAvdNames = new Set(runningAvdBySerial.values())

  for (const device of running) {
    const avdName = runningAvdBySerial.get(device.serial)
    devices.push({
      backend: 'android',
      id: device.serial,
      name: avdName ?? device.model ?? device.serial,
      state: 'booted',
      detail: device.isEmulator ? 'emulator' : 'device',
      isAvailable: true
    })
  }

  for (const avd of avds) {
    if (bootedAvdNames.has(avd)) {
      continue
    }
    devices.push({
      backend: 'android',
      id: avd,
      name: avd,
      state: 'shutdown',
      detail: 'avd',
      isAvailable: true
    })
  }

  return devices
}
