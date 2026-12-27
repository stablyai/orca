import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { EmulatorError } from '../emulator-errors'
import { ensureAdbOk } from './android-adb-result'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'

// React Native needs 8 force reversals within 3 s, each held past the 60 ms SENSOR_DELAY_UI sample.
const SHAKE_SWINGS = 10
const SWING_HOLD_MS = 100
const SWING_FORCE = 30

// A second shake must not read a mid-swing value as the one to restore.
const pendingShakes = new Map<string, Promise<void>>()
// Kept until a restore succeeds, so a failed one is not mistaken for the original next time.
const unrestored = new Map<string, string>()

export function androidShake(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  sleep: (ms: number) => Promise<void>
): Promise<void> {
  if (!serial.startsWith('emulator-')) {
    throw new EmulatorError(
      'emulator_unsupported',
      'Shake works only on Android emulators, not physical devices.'
    )
  }
  return runKeyedSerializedOperation(pendingShakes, serial, async () => {
    const sensor = async (...args: string[]): Promise<string> => {
      const { stdout } = ensureAdbOk(
        await runner(sdk.adb, ['-s', serial, 'emu', 'sensor', ...args]),
        'adb shake'
      )
      // The emulator console reports failures as "KO: ..." with exit 0.
      const failure = stdout.match(/^KO:.*$/m)?.[0]
      if (failure) {
        throw new EmulatorError('emulator_error', `adb shake failed: ${failure.trim()}`)
      }
      return stdout
    }
    const original =
      unrestored.get(serial) ??
      (await sensor('get', 'acceleration')).match(/acceleration = (\S+)/)?.[1]
    if (!original) {
      throw new EmulatorError('emulator_error', `Could not read the accelerometer of ${serial}.`)
    }
    const [, y, z] = original.split(':')
    try {
      for (let swing = 0; swing < SHAKE_SWINGS; swing += 1) {
        const x = swing % 2 === 0 ? SWING_FORCE : -SWING_FORCE
        await sensor('set', 'acceleration', `${x}:${y}:${z}`)
        await sleep(SWING_HOLD_MS)
      }
    } finally {
      unrestored.set(serial, original)
      await sensor('set', 'acceleration', original)
      unrestored.delete(serial)
    }
  })
}
