import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { adbConnectionKey, type AndroidAdbDevice } from './adb-devices'
import { ensureAdbOk } from './android-adb-result'
import { emuKillArgs } from './avd-manager'
import type { EmulatorShutdownOptions } from '../backends/emulator-backend'
import { listConfirmedAdbDevices, resolveRunningAvdNames } from './android-device-inventory'

// A frozen emulator, possibly the user's, must not keep Orca's own from powering off.
const NAME_QUERY_TIMEOUT_MS = 1_000
// Quit waits on these, so a hung adb must not hold it until the quit deadline.
const ADB_TIMEOUT_MS = 5_000

/** What became of an emulator process Orca started. */
export type AvdProcessState = 'running' | 'exited' | 'failed'

type AvdLaunchRecord = {
  avdName: string
  state: () => AvdProcessState
  /** The adb connection it came up on; null until adb lists it. */
  device: AndroidAdbDevice | null
}

export type RecordedAvdLaunch = { connectedAs: (device: AndroidAdbDevice) => void }

/** Which running emulators Orca started, by process: adb hands an exited emulator's serial to the next one. */
export class AndroidBootOwnership {
  private launches: AvdLaunchRecord[] = []
  private quitting = false

  /** Nothing would power off an emulator started after the quit sweep. */
  get isQuitting(): boolean {
    return this.quitting
  }

  record(avdName: string, state: () => AvdProcessState): RecordedAvdLaunch {
    const launch: AvdLaunchRecord = { avdName, state, device: null }
    this.launches = [...this.launches.filter((other) => other.state() !== 'failed'), launch]
    return {
      connectedAs: (device) => {
        launch.device = device
      }
    }
  }

  async powerOff(
    runner: AndroidCommandRunner,
    sdk: AndroidSdkPaths,
    serial: string,
    options: EmulatorShutdownOptions = {}
  ): Promise<void> {
    if (options.onlyIfBootedByOrca && !(await this.ownedSerials(runner, sdk)).includes(serial)) {
      return
    }
    // Opening another device waits on a closing pane, so a frozen emulator must not hold it for long.
    const timeoutMs = options.onlyIfBootedByOrca ? ADB_TIMEOUT_MS : undefined
    ensureAdbOk(await runner(sdk.adb, emuKillArgs(serial), { timeoutMs }), 'adb emulator shutdown')
    // An exiting emulator can stall adb for seconds, so quit must not ask it again.
    this.launches = this.launches.filter((launch) => launch.device?.serial !== serial)
  }

  /** At quit: Orca boots without a window, so one it no longer streams would run on unseen. */
  async powerOffOwned(
    runner: AndroidCommandRunner,
    resolveSdk: () => AndroidSdkPaths | null
  ): Promise<void> {
    this.quitting = true
    if (!this.launches.some((launch) => launch.state() !== 'failed')) {
      return
    }
    const sdk = resolveSdk()
    if (!sdk) {
      return
    }
    const serials = await this.ownedSerials(runner, sdk)
    await Promise.all(
      serials.map((serial) => runner(sdk.adb, emuKillArgs(serial), { timeoutMs: ADB_TIMEOUT_MS }))
    )
  }

  private async ownedSerials(
    runner: AndroidCommandRunner,
    sdk: AndroidSdkPaths
  ): Promise<string[]> {
    if (this.launches.length === 0) {
      return []
    }
    const devices = (await listConfirmedAdbDevices(runner, sdk, ADB_TIMEOUT_MS))?.filter(
      (device) => device.state === 'device'
    )
    if (!devices) {
      return []
    }
    const avdNames = await resolveRunningAvdNames(runner, sdk, devices, NAME_QUERY_TIMEOUT_MS)
    const isOnlyInstance = (avdName: string): boolean =>
      [...avdNames.values()].filter((name) => name === avdName).length === 1
    return devices
      .filter((device) =>
        this.launches.some((launch) => {
          const state = launch.state()
          const avdName = avdNames.get(device.serial)
          // A live process keeps its port, hence its serial, so a name read too slowly is not needed.
          if (state === 'running' && launch.device?.serial === device.serial) {
            return avdName === undefined || avdName === launch.avdName
          }
          if (launch.avdName !== avdName || state === 'failed') {
            return false
          }
          if (state === 'running') {
            return launch.device === null && isOnlyInstance(launch.avdName)
          }
          // One that exited cleanly may have handed off to qemu, which only its connection proves.
          return (
            launch.device !== null &&
            !!device.transportId &&
            adbConnectionKey(launch.device) === adbConnectionKey(device)
          )
        })
      )
      .map((device) => device.serial)
  }
}
