import { isUSKeyboardText } from '../../../shared/emulator/emulator-keyboard-frame'
import { EmulatorError } from '../emulator-errors'
import type { EmulatorGesturePoint } from '../emulator-gesture-sender'
import { sensitiveStreamLost } from '../sensitive-text-input'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { parseCurrentDisplaySize, windowDisplaysArgs } from './adb-devices'
import type { AndroidCommandRunner } from './android-command-runner'
import { androidButton, androidSwipe, androidTap, androidTypeText } from './android-input-commands'
import type { DeviceScreenSize } from './android-input-mapping'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { sendScrcpyGesture, sendScrcpyTap } from './scrcpy-control-input'
import { sendScrcpyKey, sendScrcpyText } from './scrcpy-input-queue'
import type { ScrcpyControlTarget } from './scrcpy-stream-session'

export type AndroidDeviceInputDeps = {
  runner: AndroidCommandRunner
  sdk: () => AndroidSdkPaths
  resolveSerial: (deviceId: string) => Promise<string>
  sleep: (ms: number) => Promise<void>
}

type ControlSender = (control: ScrcpyControlTarget) => boolean | Promise<boolean>
type AdbSender = (sdk: AndroidSdkPaths, serial: string) => Promise<void>

// Input prefers the live scrcpy control socket; adb shell input stays the fallback when no
// stream is open (CLI-only use) or its socket is gone.
export class AndroidDeviceInput {
  constructor(private readonly deps: AndroidDeviceInputDeps) {}

  async tap(deviceId: string, x: number, y: number): Promise<void> {
    await this.route(
      deviceId,
      (control) => sendScrcpyTap(control, x, y),
      async (sdk, serial) =>
        androidTap(this.deps.runner, sdk, serial, x, y, await this.screenSize(sdk, serial))
    )
  }

  async gesture(deviceId: string, points: EmulatorGesturePoint[]): Promise<void> {
    await this.route(
      deviceId,
      (control) => sendScrcpyGesture(control, points, this.deps.sleep),
      async (sdk, serial) =>
        androidSwipe(this.deps.runner, sdk, serial, points, await this.screenSize(sdk, serial))
    )
  }

  async type(deviceId: string, text: string, paste = false, sensitive = false): Promise<void> {
    if (sensitive) {
      return this.typeSensitive(deviceId, text)
    }
    await this.route(
      deviceId,
      (control) => sendScrcpyText(control, text, { paste }),
      (sdk, serial) => androidTypeText(this.deps.runner, sdk, serial, text)
    )
  }

  private async typeSensitive(deviceId: string, text: string): Promise<void> {
    if (!isUSKeyboardText(text)) {
      throw new EmulatorError(
        'emulator_unsupported',
        'Nothing was typed: this text needs the device clipboard, which other apps can read. Text from --text-stdin must be US keyboard characters.'
      )
    }
    let streaming = false
    await this.route(
      deviceId,
      (control) => {
        streaming = true
        return sendScrcpyText(control, text, { sensitive: true })
      },
      () => {
        if (streaming) {
          throw sensitiveStreamLost()
        }
        throw new EmulatorError(
          'emulator_no_active',
          'Text from --text-stdin needs a live stream, because adb would put it in process arguments. Run `orca emulator attach` first.'
        )
      }
    )
  }

  async button(deviceId: string, name: string): Promise<void> {
    await this.route(
      deviceId,
      (control) => sendScrcpyKey(control, name),
      (sdk, serial) => androidButton(this.deps.runner, sdk, serial, name)
    )
  }

  // Panel input already names the streaming serial, so a live session skips the adb lookup
  // that resolves AVD names.
  private async route(deviceId: string, viaControl: ControlSender, viaAdb: AdbSender) {
    let serial = deviceId
    let control = scrcpyVideoRegistry.control(deviceId)
    if (!control) {
      serial = await this.deps.resolveSerial(deviceId)
      control = scrcpyVideoRegistry.control(serial)
    }
    if (control && (await viaControl(control))) {
      return
    }
    await viaAdb(this.deps.sdk(), serial)
  }

  // `input` takes pixels of the current rotation, so read the size per call instead of caching it.
  private async screenSize(sdk: AndroidSdkPaths, serial: string): Promise<DeviceScreenSize> {
    // Short, so a stalled read cannot send the input after the caller has given up.
    const displays = await this.deps.runner(sdk.adb, windowDisplaysArgs(serial), {
      timeoutMs: 5_000
    })
    const size = displays.code === 0 ? parseCurrentDisplaySize(displays.stdout) : null
    if (!size) {
      throw new EmulatorError('emulator_error', `Could not read screen size for ${serial}.`)
    }
    return size
  }
}
