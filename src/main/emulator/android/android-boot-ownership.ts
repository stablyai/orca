import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { adbConnectionKey, type AndroidAdbDevice } from './adb-devices'
import { ensureAdbOk } from './android-adb-result'
import { emuKillArgs } from './avd-manager'
import type { EmulatorShutdownOptions } from '../backends/emulator-backend'
import { listConfirmedAdbDevices, resolveRunningAvdNames } from './android-device-inventory'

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
    ensureAdbOk(await runner(sdk.adb, emuKillArgs(serial)), 'adb emulator shutdown')
    // An exiting emulator can stall adb for seconds, so quit must not ask it again.
    this.launches = this.launches.filter((launch) => launch.device?.serial !== serial)
  }

  /** At quit: Orca boots without a window, so one it no longer streams would run on unseen. */
  async powerOffOwned(
    runner: AndroidCommandRunner,
    resolveSdk: () => AndroidSdkPaths | null
  ): Promise<void> {
    if (!this.launches.some((launch) => launch.state() !== 'failed')) {
      return
    }
    const sdk = resolveSdk()
    if (!sdk) {
      return
    }
    const serials = await this.ownedSerials(runner, sdk)
    await Promise.all(serials.map((serial) => runner(sdk.adb, emuKillArgs(serial))))
  }

  private async ownedSerials(
    runner: AndroidCommandRunner,
    sdk: AndroidSdkPaths
  ): Promise<string[]> {
    if (this.launches.length === 0) {
      return []
    }
    const devices = (await listConfirmedAdbDevices(runner, sdk))?.filter(
      (device) => device.state === 'device'
    )
    if (!devices) {
      return []
    }
    const avdNames = await resolveRunningAvdNames(runner, sdk, devices)
    return devices
      .filter((device) =>
        this.launches.some((launch) => {
          const state = launch.state()
          if (launch.avdName !== avdNames.get(device.serial) || state === 'failed') {
            return false
          }
          // Before adb registration only a live process holding the AVD lock proves ownership.
          if (!launch.device) {
            return (
              state === 'running' &&
              [...avdNames.values()].filter((name) => name === launch.avdName).length === 1
            )
          }
          return (
            !!device.transportId && adbConnectionKey(launch.device) === adbConnectionKey(device)
          )
        })
      )
      .map((device) => device.serial)
  }
}
