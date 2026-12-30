import { platform } from 'node:os'
import { EmulatorError } from '../emulator-errors'
import { emulatorFailureText } from '#shared/emulator/emulator-failure-copy'
import { runDeviceAdd } from '../emulator-dropped-file'
import type { EmulatorKeyName } from '#shared/emulator/emulator-key-name'
import type { EmulatorSessionInfo } from '../emulator-types'
import type { EmulatorAddedFile } from '#shared/emulator/emulator-added-file'
import { addFileToSimulator } from '../simulator-file-add'
import {
  listSimulatorDevices,
  normalizeSimulatorUdid,
  resolveSimulatorUdid,
  type SimulatorDevice
} from '../simctl-simulator-devices'
import { installSimulatorApp, launchSimulatorApp } from '../simulator-app-control'
import {
  captureSimulatorScreenshot,
  openSimulatorUrl,
  shakeSimulator
} from '../simctl-device-actions'
import { SimulatorBootOwnership } from '../simulator-boot-ownership'
import {
  assertServeSimHostSupported,
  execServeSimCommand,
  isMissingFramebufferError,
  parseServeSimCommandArgs,
  persistentMissingFramebufferError,
  resolveServeSimExecutable,
  serveSimKillArgs,
  stripEmulatorTargetArgs,
  type ServeSimExecutable
} from '../serve-sim-execution'
import { waitForServeSimEndpointReady } from '../serve-sim-endpoint-readiness'
import {
  killServeSimHelperProcessesForDevice,
  listServeSimHelperProcessesForDevice
} from '../serve-sim-helper-processes'
import type { EmulatorBridgeOptions } from '../emulator-bridge-types'
import { typeOnScreen } from '../ios-on-screen-keyboard'
import { sendEmulatorGestureSequence, type EmulatorGesturePoint } from '../emulator-gesture-sender'
import { parseServeSimDetachedSession } from '../serve-sim-detached-session'
import type { AxOrientation } from '../serve-sim-ax-normalization'
import { deviceTapPointForAxPoint } from '../serve-sim-ax-tap-point'
import { requestServeSimAccessibilityTree } from '../serve-sim-accessibility-tree'
import { hideNativeSimulatorApp } from '../simulator-app-visibility'
import { assertSimulatorInputNotShadowedByDeviceHub } from '../simulator-device-hub-input'
import { syncServeSimOrientation } from '../simulator-orientation'
import { SimulatorHardwareKeyboardSync } from '../simulator-hardware-keyboard-layout'
import {
  pressSimulatorKey,
  runSimulatorPasteCommand,
  typeSimulatorText
} from '../simulator-text-input'
import { checkIosToolsAvailability } from './ios-emulator-availability'
import { toEmulatorDevice } from './ios-emulator-device'
import type {
  BackendAvailability,
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorDevice,
  EmulatorShutdownOptions
} from './emulator-backend'

export class IosEmulatorBackend implements EmulatorBackend {
  readonly kind = 'ios' as const
  readonly streamCodec = 'mjpeg' as const
  readonly capabilities: EmulatorBackendCapabilities = {
    install: true,
    launch: true,
    permissions: false,
    accessibilityTree: true,
    logcat: false,
    openUrl: true,
    screenshot: true
  }

  private cachedServeSimExecutable: ServeSimExecutable | undefined
  private readonly hardwareKeyboardSync = new SimulatorHardwareKeyboardSync()
  private readonly bootOwnership = new SimulatorBootOwnership()
  private readonly waitForEndpointReady: (endpoint: string) => Promise<boolean>

  constructor(
    options: EmulatorBridgeOptions = {},
    // The bridge owns sessions; the backend only needs a device's helper socket for text input.
    private readonly helperWsUrl: (udid: string) => string | null = () => null
  ) {
    this.waitForEndpointReady = options.waitForEndpointReady ?? waitForServeSimEndpointReady
  }

  // Defer runtime materialization and its macOS copy/xattr work until the first emulator command.
  private get serveSimExecutable(): ServeSimExecutable {
    this.cachedServeSimExecutable ??= resolveServeSimExecutable()
    return this.cachedServeSimExecutable
  }

  isSupportedOnHost(): boolean {
    return platform() === 'darwin'
  }

  async resolveDeviceId(deviceOrName: string): Promise<string> {
    return resolveSimulatorUdid(deviceOrName, this.serveSimExecutable)
  }

  async ownsDevice(id: string): Promise<boolean> {
    if (!this.isSupportedOnHost()) {
      return false
    }
    try {
      const udid = normalizeSimulatorUdid(id)
      const needle = id.toLowerCase()
      const devices = await listSimulatorDevices()
      return devices.some((device) => device.udid === udid || device.name.toLowerCase() === needle)
    } catch {
      return false
    }
  }

  async listDevices(): Promise<EmulatorDevice[]> {
    return (await listSimulatorDevices()).map(toEmulatorDevice)
  }

  async listSimulators(): Promise<SimulatorDevice[]> {
    return listSimulatorDevices()
  }

  async checkServeSimAvailable(): Promise<void> {
    assertServeSimHostSupported()
    await this.execServeSim(['--help'], { timeoutMs: 10_000 })
  }

  async checkAvailability(): Promise<BackendAvailability> {
    if (!this.isSupportedOnHost()) {
      return { available: false, devices: [], message: 'iOS Simulator requires macOS.' }
    }
    return checkIosToolsAvailability(this)
  }

  async tap(deviceId: string, x: number, y: number, axOrientation?: AxOrientation): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    // Why: like gestures, taps are in the native portrait frame; serve-sim 0.1.49+ remaps landscape without --raw.
    const point = axOrientation
      ? await deviceTapPointForAxPoint({ x, y }, axOrientation, udid)
      : { x, y }
    await this.execServeSim(['tap', `${point.x}`, `${point.y}`, '--raw', '-d', udid])
  }

  async gesture(
    deviceId: string,
    points: EmulatorGesturePoint[],
    wsUrl: string | null
  ): Promise<void> {
    if (points.length === 0) {
      return
    }
    if (!wsUrl) {
      throw new EmulatorError('emulator_no_active', 'No active emulator stream for gesture input')
    }
    await assertSimulatorInputNotShadowedByDeviceHub(deviceId)
    await sendEmulatorGestureSequence(wsUrl, points)
  }

  async type(deviceId: string, text: string, paste = false, sensitive = false): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    await typeSimulatorText({
      udid,
      text,
      paste,
      sensitive,
      wsUrl: this.helperWsUrl(udid),
      usHardwareKeyboard: () => this.hardwareKeyboardSync.isUSHardwareKeyboard(udid),
      // stdin, because any process on the host can read another's arguments.
      typeKeys: () => this.execServeSim(['type', '--stdin', '-d', udid], { input: text }),
      pasteKeyCode: () => this.hardwareKeyboardSync.pasteKeyCode(udid)
    })
  }

  async typeOnScreen(
    deviceId: string,
    text: string,
    { sensitive, axUrl }: { sensitive: boolean; axUrl?: string }
  ): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    const wsUrl = this.helperWsUrl(udid)
    if (!wsUrl || !axUrl) {
      throw new EmulatorError('emulator_no_active', 'No active emulator stream for text input')
    }
    await typeOnScreen({
      udid,
      text,
      sensitive,
      readTree: () => requestServeSimAccessibilityTree(axUrl),
      send: (points) => sendEmulatorGestureSequence(wsUrl, points)
    })
  }

  async key(deviceId: string, key: EmulatorKeyName): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    await pressSimulatorKey(udid, key, this.helperWsUrl(udid))
  }

  restoreHardwareKeyboardLayout = (deviceId: string): Promise<void> =>
    this.hardwareKeyboardSync.restore(deviceId)
  async syncHardwareKeyboardLayout(deviceId: string): Promise<boolean> {
    return this.hardwareKeyboardSync.sync(await this.resolveDeviceId(deviceId))
  }

  async button(deviceId: string, name: string): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await (name === 'shake'
      ? shakeSimulator(udid)
      : this.execServeSim(['button', name, '-d', udid]))
  }

  async rotate(deviceId: string, orientation: string): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await this.execServeSim(['rotate', orientation, '-d', udid])
  }

  async exec(deviceId: string, command: string): Promise<unknown> {
    const udid = await this.resolveDeviceId(deviceId)
    const rawArgs = stripEmulatorTargetArgs(parseServeSimCommandArgs(command.trim()))
    const run = () => this.execServeSim([...rawArgs, '-d', udid], { json: true })
    // serve-sim takes its own options before the subcommand, so only a leading option leaves it unknown.
    const mayPaste =
      rawArgs[0] === 'paste' || (rawArgs[0]?.startsWith('-') && rawArgs.includes('paste'))
    return mayPaste ? runSimulatorPasteCommand(udid, run) : run()
  }

  async addFile(deviceId: string, filePath: string): Promise<EmulatorAddedFile> {
    const udid = await this.resolveDeviceId(deviceId)
    return runDeviceAdd(udid, () => addFileToSimulator(udid, filePath))
  }

  async installApp(deviceId: string, appPath: string): Promise<void> {
    await installSimulatorApp(await this.resolveDeviceId(deviceId), appPath)
  }

  async launchApp(deviceId: string, bundleId: string, activity?: string): Promise<void> {
    await launchSimulatorApp(await this.resolveDeviceId(deviceId), bundleId, activity)
  }

  async openUrl(deviceId: string, link: string): Promise<void> {
    await openSimulatorUrl(await this.resolveDeviceId(deviceId), link)
  }

  async screenshot(deviceId: string): Promise<Buffer> {
    return captureSimulatorScreenshot(await this.resolveDeviceId(deviceId))
  }

  async accessibilityTree(
    _deviceId: string,
    axUrl?: string,
    readTimeoutMs?: number
  ): Promise<unknown> {
    if (!axUrl) {
      throw new EmulatorError(
        'emulator_no_active',
        'No active iOS emulator AX endpoint — attach the simulator first.'
      )
    }
    return requestServeSimAccessibilityTree(axUrl, readTimeoutMs)
  }

  async startSession(deviceId: string): Promise<EmulatorSessionInfo> {
    assertServeSimHostSupported() // Fail before booting a simulator the helper cannot drive.
    const udid = await this.resolveDeviceId(deviceId)
    await this.bootOwnership.boot(udid)
    const startDetachedHelper = async (): Promise<EmulatorSessionInfo> => {
      const raw = await this.execServeSim(['--detach', '-q', udid], { json: true })
      return parseServeSimDetachedSession(raw, udid)
    }

    const waitForReadyOrKill = async (info: EmulatorSessionInfo): Promise<boolean> => {
      if (
        (await this.waitForEndpointReady(info.streamUrl)) &&
        (await this.hasHelperForSession(info))
      ) {
        return true
      }
      await this.stopHelperForDevice(info.deviceUdid, {
        helperPid: info.helperPid,
        includeOrphaned: true
      })
      return false
    }

    // CoreSimulator can report Booted without framebuffer ports; retry once after shutdown/boot.
    let didRecycleWedgedBoot = false
    const startHelperRecyclingWedgedBoot = async (): Promise<EmulatorSessionInfo> => {
      try {
        return await startDetachedHelper()
      } catch (error) {
        if (!isMissingFramebufferError(error)) {
          throw error
        }
        if (didRecycleWedgedBoot) {
          throw persistentMissingFramebufferError(udid, error)
        }
        didRecycleWedgedBoot = true
        await this.bootOwnership.reboot(udid)
        try {
          return await startDetachedHelper()
        } catch (retryError) {
          if (!isMissingFramebufferError(retryError)) {
            throw retryError
          }
          throw persistentMissingFramebufferError(udid, retryError)
        }
      }
    }

    let info = await startHelperRecyclingWedgedBoot()
    if (!(await waitForReadyOrKill(info))) {
      info = await startHelperRecyclingWedgedBoot()
      if (!(await waitForReadyOrKill(info))) {
        throw new EmulatorError(
          'emulator_helper_failed',
          emulatorFailureText('serveSimEndpointUnreachable')
        )
      }
    }
    // Best effort: a failed read leaves the helper's own portrait default.
    await syncServeSimOrientation(udid, info.wsUrl).catch(() => {})
    // Keep the native Simulator window hidden while Orca embeds its stream.
    await hideNativeSimulatorApp().catch(() => {})
    return { ...info, streamCodec: 'mjpeg', backend: 'ios' }
  }

  async stopHelperForDevice(
    deviceId: string,
    options: { helperPid?: number; includeOrphaned?: boolean } = {}
  ): Promise<void> {
    // The pane is detaching, so the simulator gets back the keyboard layout it had before Orca.
    const restoreKeyboardLayout = this.hardwareKeyboardSync.restore(deviceId)
    await this.execServeSim(serveSimKillArgs(deviceId)).catch(() => {})
    // Stale helpers can outlive the state file that serve-sim --kill relies on.
    await killServeSimHelperProcessesForDevice(deviceId, options).catch(() => {})
    await restoreKeyboardLayout
  }

  async shutdownDevice(deviceId: string, options?: EmulatorShutdownOptions): Promise<void> {
    await this.bootOwnership.shutdown(deviceId, options)
  }

  async isSessionReusable(info: EmulatorSessionInfo): Promise<boolean> {
    if (!(await this.waitForEndpointReady(info.streamUrl))) {
      return false
    }
    return this.hasHelperForSession(info)
  }

  private async hasHelperForSession(info: EmulatorSessionInfo): Promise<boolean> {
    try {
      const helpers = await listServeSimHelperProcessesForDevice(info.deviceUdid, {
        helperPid: info.helperPid,
        includeOrphaned: info.helperPid === undefined
      })
      return helpers.length > 0
    } catch {
      // Endpoint readiness already proves the helper is serving; never recycle it on a failed ps read.
      return true
    }
  }

  private execServeSim(args: string[], options?: Parameters<typeof execServeSimCommand>[2]) {
    return execServeSimCommand(this.serveSimExecutable, args, options)
  }
}
