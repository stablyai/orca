import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { adbConnectionKey, type AndroidAdbDevice } from './adb-devices'
import { listRunningAdbDevices, resolveRunningAvdNames } from './android-device-inventory'

/** What became of an emulator process Orca started. */
export type AvdProcessState = 'running' | 'exited' | 'failed'

type AvdLaunchRecord = {
  avdName: string
  state: () => AvdProcessState
  /** The adb connection it came up on; null until adb lists it. */
  connection: string | null
}

export type RecordedAvdLaunch = { connectedAs: (device: AndroidAdbDevice) => void }

/** Which running emulators Orca started, by process: adb hands an exited emulator's serial to the next one. */
export class AndroidBootOwnership {
  private launches: AvdLaunchRecord[] = []

  record(avdName: string, state: () => AvdProcessState): RecordedAvdLaunch {
    const launch: AvdLaunchRecord = { avdName, state, connection: null }
    this.launches = [...this.launches.filter((other) => other.state() !== 'failed'), launch]
    return {
      connectedAs: (device) => {
        launch.connection = adbConnectionKey(device)
      }
    }
  }

  async ownedSerials(runner: AndroidCommandRunner, sdk: AndroidSdkPaths): Promise<string[]> {
    if (this.launches.length === 0) {
      return []
    }
    const devices = await listRunningAdbDevices(runner, sdk)
    const avdNames = await resolveRunningAvdNames(runner, sdk, devices)
    return devices
      .filter((device) =>
        this.launches.some((launch) => {
          const state = launch.state()
          // A live process holds its AVD's lock, so the running instance is its own. One that exited
          // cleanly may have handed off to qemu, which only its adb connection can prove.
          return (
            launch.avdName === avdNames.get(device.serial) &&
            (state === 'running' ||
              (state === 'exited' && launch.connection === adbConnectionKey(device)))
          )
        })
      )
      .map((device) => device.serial)
  }
}
