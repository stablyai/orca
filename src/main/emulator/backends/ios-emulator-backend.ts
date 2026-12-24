import { platform } from 'node:os'
import { EmulatorError } from '../emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorKeyName } from '../../../shared/emulator/emulator-key-name'
import type { EmulatorSessionInfo } from '../emulator-types'
import {
  listSimulatorDevices,
  resolveSimulatorUdid,
  type SimulatorDevice
} from '../simctl-simulator-devices'
import { SimulatorBootOwnership } from '../simulator-boot-ownership'
import {
  assertServeSimHostSupported,
  execServeSimCommand,
  isMissingFramebufferError,
  parseServeSimCommandArgs,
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
import { sendEmulatorGestureSequence, type EmulatorGesturePoint } from '../emulator-gesture-sender'
import { parseServeSimDetachedSession } from '../serve-sim-detached-session'
import { requestServeSimAccessibilityTree } from '../serve-sim-accessibility-tree'
import { hideNativeSimulatorApp } from '../simulator-app-visibility'
import { assertSimulatorInputNotShadowedByDeviceHub } from '../simulator-device-hub-input'
import { syncServeSimOrientation } from '../simulator-orientation'
import { SimulatorHardwareKeyboardSync } from '../simulator-hardware-keyboard-layout'
import { pressSimulatorKey, typeSimulatorText } from '../simulator-text-input'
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
    install: false,
    launch: false,
    permissions: false,
    accessibilityTree: true,
    logcat: false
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
      const needle = id.toLowerCase()
      const devices = await listSimulatorDevices()
      return devices.some((device) => device.udid === id || device.name.toLowerCase() === needle)
    } catch {
      return false
    }
  }

  async listDevices(): Promise<EmulatorDevice[]> {
    const devices = await listSimulatorDevices()
    return devices.map((device) => toEmulatorDevice(device))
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
    let devices: EmulatorDevice[] = []
    try {
      devices = await this.listDevices()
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
      await this.checkServeSimAvailable()
    } catch (error) {
      return {
        available: false,
        devices,
        message: error instanceof Error ? error.message : 'serve-sim is unavailable.'
      }
    }
    return { available: true, devices, message: 'Ready' }
  }

  async tap(deviceId: string, x: number, y: number): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    // Why: like gestures, taps are in the native portrait frame; serve-sim 0.1.49+ remaps landscape without --raw.
    await this.execServeSim(['tap', x.toString(), y.toString(), '--raw', '-d', udid])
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
    if (sensitive) {
      // Device Hub can take over while the keys are being sent.
      await assertSimulatorInputNotShadowedByDeviceHub(udid)
    }
  }

  async key(deviceId: string, key: EmulatorKeyName): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await assertSimulatorInputNotShadowedByDeviceHub(udid)
    await pressSimulatorKey({ udid, key, wsUrl: this.helperWsUrl(udid) })
  }

  restoreHardwareKeyboardLayout = (deviceId: string): Promise<void> =>
    this.hardwareKeyboardSync.restore(deviceId)
  async syncHardwareKeyboardLayout(deviceId: string): Promise<boolean> {
    return this.hardwareKeyboardSync.sync(await this.resolveDeviceId(deviceId))
  }

  async button(deviceId: string, name: string): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await this.execServeSim(['button', name, '-d', udid])
  }

  async rotate(deviceId: string, orientation: string): Promise<void> {
    const udid = await this.resolveDeviceId(deviceId)
    await this.execServeSim(['rotate', orientation, '-d', udid])
  }

  async exec(deviceId: string, command: string): Promise<unknown> {
    const udid = await this.resolveDeviceId(deviceId)
    const rawArgs = stripEmulatorTargetArgs(parseServeSimCommandArgs(command.trim()))
    return this.execServeSim([...rawArgs, '-d', udid], { json: true })
  }

  async accessibilityTree(_deviceId: string, axUrl?: string): Promise<unknown> {
    if (!axUrl) {
      throw new EmulatorError(
        'emulator_no_active',
        'No active iOS emulator AX endpoint — attach the simulator first.'
      )
    }
    return requestServeSimAccessibilityTree(axUrl)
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

    const throwPersistentMissingFramebuffer = (error: EmulatorError): never => {
      throw new EmulatorError(
        'emulator_helper_failed',
        `Simulator ${udid} keeps booting without a working display (no framebuffer descriptor), even after a reboot. Erase it with \`xcrun simctl erase ${udid}\` or recreate it in Xcode > Window > Devices and Simulators.\n\n${error.message}`
      )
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
          return throwPersistentMissingFramebuffer(error)
        }
        didRecycleWedgedBoot = true
        await this.bootOwnership.reboot(udid)
        try {
          return await startDetachedHelper()
        } catch (retryError) {
          if (!isMissingFramebufferError(retryError)) {
            throw retryError
          }
          return throwPersistentMissingFramebuffer(retryError)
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

  private async execServeSim(
    args: string[],
    options?: { json?: boolean; timeoutMs?: number; input?: string }
  ): Promise<unknown> {
    return execServeSimCommand(this.serveSimExecutable, args, options)
  }
}
