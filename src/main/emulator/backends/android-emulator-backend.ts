import { EmulatorError } from '../emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { runDeviceAdd } from '../emulator-dropped-file'
import type { EmulatorKeyName } from '../../../shared/emulator/emulator-key-name'
import type { EmulatorSessionInfo } from '../emulator-types'
import type { EmulatorAddedFile } from '../../../shared/emulator/emulator-added-file'
import { addFileToAndroid } from '../android/android-file-add'
import type {
  BackendAvailability,
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorDevice,
  EmulatorShutdownOptions,
  EmulatorStartOptions
} from './emulator-backend'
import { checkAndroidAvailability } from './android-emulator-availability'
import type { AndroidSdkPaths } from '../android/android-sdk-discovery'
import { AndroidSdkState } from '../android/android-sdk-state'
import { androidExec, androidRotate } from '../android/android-input-commands'
import { androidButtonNameForKey } from '../android/android-input-mapping'
import { AndroidDeviceInput } from '../android/android-device-input'
import {
  execFileAndroidCommandRunner,
  type AndroidCommandRunner
} from '../android/android-command-runner'
import {
  findRunningSerial,
  listAndroidDevices,
  listConfirmedAdbDevices,
  listConfirmedAdbSerials,
  resolveRunningAvdNames
} from '../android/android-device-inventory'
import {
  captureAndroidLogcat,
  dumpAndroidAccessibilityTree,
  installAndroidApk,
  launchAndroidApp,
  setAndroidPermission
} from '../android/android-capability-operations'
import type { AndroidPermissionOp } from '../android/android-permissions'
import { openAndroidUrl } from '../android/android-open-url'
import { captureAndroidScreenshot } from '../android/android-screenshot'
import { androidShake } from '../android/android-shake'
import { bootAndroidDevice } from '../android/android-avd-boot'
import { AndroidBootOwnership } from '../android/android-boot-ownership'
import { ensureScrcpyServerJar } from '../android/scrcpy-server-download'
import {
  startAndroidStreamSession,
  type StartAndroidStream
} from '../android/android-stream-session-starter'
import { AndroidStreamController } from '../android/android-stream-controller'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { ANDROID_AVD_BOOT_TIMEOUT_MS } from '../../../shared/emulator/emulator-attach-timeouts'
import type { EmulatorAttachTarget } from '../emulator-device-occupancy'
import type { EmulatorGesturePoint } from '../emulator-gesture-sender'

export type AndroidEmulatorBackendOptions = {
  runner?: AndroidCommandRunner
  // undefined discovers the host SDK; null explicitly disables it.
  sdk?: AndroidSdkPaths | null
  bootTimeoutMs?: number
  pollIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  ensureJar?: () => Promise<string>
  startStreamSession?: StartAndroidStream
  streamMaxSize?: number
}

const DEFAULT_POLL_INTERVAL_MS = 2_000

export class AndroidEmulatorBackend implements EmulatorBackend {
  readonly kind = 'android' as const
  readonly streamCodec = 'h264' as const
  readonly capabilities: EmulatorBackendCapabilities = {
    install: true,
    launch: true,
    permissions: true,
    accessibilityTree: true,
    logcat: true,
    openUrl: true,
    screenshot: true
  }

  private readonly runner: AndroidCommandRunner
  private readonly sdkState: AndroidSdkState
  private readonly bootTimeoutMs: number
  private readonly pollIntervalMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly ensureJar: () => Promise<string>
  private readonly startStreamSession: StartAndroidStream
  private readonly streamMaxSize: number
  private readonly streams: AndroidStreamController
  private readonly input: AndroidDeviceInput
  // A second launch of a booting AVD exits on its lock, so concurrent attaches share one boot.
  private readonly bootsInFlight = new Map<string, Promise<string>>()
  private readonly bootOwnership = new AndroidBootOwnership()

  constructor(options: AndroidEmulatorBackendOptions = {}) {
    this.runner = options.runner ?? execFileAndroidCommandRunner
    this.sdkState = new AndroidSdkState(options.sdk !== undefined, options.sdk ?? null)
    this.bootTimeoutMs = options.bootTimeoutMs ?? ANDROID_AVD_BOOT_TIMEOUT_MS
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.sleep = options.sleep ?? defaultSleep
    this.ensureJar = options.ensureJar ?? ensureScrcpyServerJar
    this.startStreamSession = options.startStreamSession ?? startAndroidStreamSession
    this.streamMaxSize = options.streamMaxSize ?? 1280
    this.streams = new AndroidStreamController({
      runner: this.runner,
      sdk: () => this.requireSdk(),
      ensureJar: this.ensureJar,
      startStreamSession: this.startStreamSession,
      maxSize: this.streamMaxSize
    })
    this.input = new AndroidDeviceInput({
      runner: this.runner,
      sdk: () => this.requireSdk(),
      resolveSerial: (deviceId) => this.resolveDeviceId(deviceId),
      sleep: this.sleep
    })
  }

  isSupportedOnHost(): boolean {
    return this.sdkState.resolve() !== null
  }

  async checkAvailability(): Promise<BackendAvailability> {
    return checkAndroidAvailability(this.sdkState.resolve(), () => this.listDevices())
  }

  async listDevices(): Promise<EmulatorDevice[]> {
    const sdk = this.sdkState.resolve()
    return sdk ? listAndroidDevices(this.runner, sdk) : []
  }

  async listRunningDeviceIds(): Promise<string[] | null> {
    const sdk = this.sdkState.resolve()
    return sdk ? listConfirmedAdbSerials(this.runner, sdk) : null
  }

  async ownsDevice(id: string): Promise<boolean> {
    if (!this.sdkState.resolve()) {
      return false
    }
    const sdk = this.requireSdk()
    const devices = await listAndroidDevices(this.runner, sdk, { includeSystemMetadata: false })
    return devices.some((device) => device.id === id || device.name === id)
  }

  async resolveDeviceId(deviceOrName: string): Promise<string> {
    const serial = await findRunningSerial(this.runner, this.requireSdk(), deviceOrName)
    if (serial) {
      return serial
    }
    throw new EmulatorError(
      'emulator_device_not_found',
      emulatorFailureText('androidDeviceNotRunning', { device: deviceOrName })
    )
  }

  // Starts by the name given, because a serial can belong to another AVD by the time it is used.
  async resolveAttachTarget(deviceOrName: string): Promise<EmulatorAttachTarget> {
    const sdk = this.requireSdk()
    const devices = (await listConfirmedAdbDevices(this.runner, sdk)) ?? []
    const names = await resolveRunningAvdNames(this.runner, sdk, devices)
    const ids = [...names].find((serialAndName) => serialAndName.includes(deviceOrName))
    return { device: deviceOrName, ids: ids ?? [deviceOrName] }
  }

  async startSession(
    deviceId: string,
    options?: EmulatorStartOptions
  ): Promise<EmulatorSessionInfo> {
    return this.streams.start(await this.ensureBooted(deviceId, options))
  }

  async stopHelperForDevice(
    deviceId: string,
    _options: { helperPid?: number; includeOrphaned?: boolean } = {}
  ): Promise<void> {
    // Only live handles establish ownership; scrcpy socket names are shared with other tools.
    this.streams.stop(deviceId)
  }

  async shutdownDevice(deviceId: string, options?: EmulatorShutdownOptions): Promise<void> {
    await this.withSerial(deviceId, (sdk, serial) =>
      this.bootOwnership.powerOff(this.runner, sdk, serial, options)
    )
  }

  async shutdownDevicesBootedByOrca(): Promise<void> {
    await this.bootOwnership.powerOffOwned(this.runner, () => this.sdkState.resolve())
  }

  async isSessionReusable(info: EmulatorSessionInfo): Promise<boolean> {
    // Reuse the registered stream so remounts replay cached video instead of restarting scrcpy.
    return scrcpyVideoRegistry.has(info.deviceUdid)
  }

  async tap(deviceId: string, x: number, y: number): Promise<void> {
    await this.input.tap(deviceId, x, y)
  }

  async gesture(
    deviceId: string,
    points: EmulatorGesturePoint[],
    _wsUrl: string | null
  ): Promise<void> {
    await this.input.gesture(deviceId, points)
  }

  async type(deviceId: string, text: string, paste = false): Promise<void> {
    await this.input.type(deviceId, text, paste)
  }

  async key(deviceId: string, key: EmulatorKeyName): Promise<void> {
    await this.input.button(deviceId, androidButtonNameForKey(key))
  }

  async button(deviceId: string, name: string): Promise<void> {
    if (name === 'shake') {
      await this.withSerial(deviceId, (sdk, serial) =>
        androidShake(this.runner, sdk, serial, this.sleep)
      )
      return
    }
    await this.input.button(deviceId, name)
  }

  async rotate(deviceId: string, orientation: string): Promise<void> {
    const serial = await this.resolveDeviceId(deviceId)
    await androidRotate(this.runner, this.requireSdk(), serial, orientation)
  }

  async exec(deviceId: string, command: string): Promise<unknown> {
    return this.withSerial(deviceId, (sdk, serial) =>
      androidExec(this.runner, sdk, serial, command)
    )
  }

  async addFile(deviceId: string, filePath: string): Promise<EmulatorAddedFile> {
    return this.withSerial(deviceId, (sdk, serial) =>
      runDeviceAdd(serial, () => addFileToAndroid(this.runner, sdk, serial, filePath))
    )
  }

  async installApp(
    deviceId: string,
    apkPath: string,
    options?: { reinstall?: boolean }
  ): Promise<void> {
    await this.withSerial(deviceId, (sdk, serial) =>
      installAndroidApk(this.runner, sdk, serial, apkPath, options)
    )
  }

  async launchApp(deviceId: string, packageName: string, activity?: string): Promise<void> {
    await this.withSerial(deviceId, (sdk, serial) =>
      launchAndroidApp(this.runner, sdk, serial, packageName, activity)
    )
  }

  async setPermission(
    deviceId: string,
    op: AndroidPermissionOp,
    packageName: string,
    permission?: string
  ): Promise<void> {
    await this.withSerial(deviceId, (sdk, serial) =>
      setAndroidPermission(this.runner, sdk, serial, op, packageName, permission)
    )
  }

  async openUrl(deviceId: string, link: string): Promise<void> {
    await this.withSerial(deviceId, (sdk, serial) => openAndroidUrl(this.runner, sdk, serial, link))
  }

  async screenshot(deviceId: string): Promise<Buffer> {
    return this.withSerial(deviceId, (sdk, serial) =>
      captureAndroidScreenshot(this.runner, sdk, serial)
    )
  }

  async accessibilityTree(deviceId: string): Promise<unknown> {
    return this.withSerial(deviceId, (sdk, serial) =>
      dumpAndroidAccessibilityTree(this.runner, sdk, serial)
    )
  }

  async logcat(
    deviceId: string,
    options?: { lines?: number; filters?: readonly string[] }
  ): Promise<unknown> {
    return this.withSerial(deviceId, (sdk, serial) =>
      captureAndroidLogcat(this.runner, sdk, serial, options)
    )
  }

  private async withSerial<T>(
    deviceId: string,
    run: (sdk: AndroidSdkPaths, serial: string) => Promise<T>
  ): Promise<T> {
    return run(this.requireSdk(), await this.resolveDeviceId(deviceId))
  }

  async ensureBooted(deviceOrName: string, options?: EmulatorStartOptions): Promise<string> {
    const inFlight = this.bootsInFlight.get(deviceOrName)
    if (inFlight) {
      return inFlight
    }
    const boot = bootAndroidDevice(this.runner, this.requireSdk(), deviceOrName, {
      gpu: options?.gpu,
      bootTimeoutMs: this.bootTimeoutMs,
      pollIntervalMs: this.pollIntervalMs,
      sleep: this.sleep,
      ownership: this.bootOwnership
    }).finally(() => this.bootsInFlight.delete(deviceOrName))
    this.bootsInFlight.set(deviceOrName, boot)
    return boot
  }

  private requireSdk(): AndroidSdkPaths {
    return this.sdkState.require()
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
