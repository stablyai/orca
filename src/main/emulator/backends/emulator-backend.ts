import type { AxOrientation } from '../serve-sim-ax-normalization'
import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'
import type { EmulatorAddedFile } from '../../../shared/emulator/emulator-added-file'
import type { EmulatorAttachTarget } from '../emulator-device-occupancy'
import type { EmulatorGesturePoint } from '../emulator-gesture-sender'
import type { EmulatorKeyName } from '../../../shared/emulator/emulator-key-name'
import type {
  EmulatorBackendKind,
  EmulatorSessionInfo,
  EmulatorStreamCodec
} from '../emulator-types'
import type { EmulatorCodedMessage } from '../../../shared/emulator/emulator-failure-copy'

export type { EmulatorBackendKind, EmulatorStreamCodec }

// IDs are opaque selectors resolved by each backend (simulator UDID, adb serial, or AVD name).
export type EmulatorDevice = {
  backend: EmulatorBackendKind
  id: string
  name: string
  state: 'shutdown' | 'booting' | 'booted'
  detail?: string
  isAvailable: boolean
  lastUsedAt?: string
  availabilityError?: string
  osVersion?: string
  apiLevel?: string
}

/** `gpu` applies only to an Android AVD this start boots. */
export type EmulatorStartOptions = { gpu?: AndroidGpuMode }

export type EmulatorBackendCapabilities = {
  install: boolean
  launch: boolean
  permissions: boolean
  accessibilityTree: boolean
  logcat: boolean
  openUrl: boolean
  screenshot: boolean
}

export type BackendAvailability = EmulatorCodedMessage & {
  available: boolean
  devices: EmulatorDevice[]
  sdkPath?: string
}

export type EmulatorTargetOpts = {
  device?: string
  emulator?: string
  worktreeId?: string
}

/** `onlyIfBootedByOrca` leaves a device the user booted running. */
export type EmulatorShutdownOptions = { onlyIfBootedByOrca?: boolean }

// The bridge owns active-workspace state; backends own device, helper, and input operations.
export type EmulatorBackend = {
  readonly kind: EmulatorBackendKind
  readonly streamCodec: EmulatorStreamCodec
  readonly capabilities: EmulatorBackendCapabilities

  isSupportedOnHost(): boolean
  checkAvailability(): Promise<BackendAvailability>
  listDevices(): Promise<EmulatorDevice[]>
  /** Ids of devices confirmed running now; null when the host could not answer. */
  listRunningDeviceIds?(): Promise<string[] | null>
  ownsDevice(id: string): Promise<boolean>
  resolveDeviceId(deviceOrName: string): Promise<string>
  /** For a backend whose devices go by several ids; the device may still be shut down. */
  resolveAttachTarget?(deviceOrName: string): Promise<EmulatorAttachTarget>

  startSession(deviceId: string, options?: EmulatorStartOptions): Promise<EmulatorSessionInfo>
  // Stop the helper for a device without powering it off.
  stopHelperForDevice(
    deviceId: string,
    options?: { helperPid?: number; includeOrphaned?: boolean }
  ): Promise<void>
  shutdownDevice(deviceId: string, options?: EmulatorShutdownOptions): Promise<void>
  /** Powers off what Orca booted without a window, whether or not a session still streams it. */
  shutdownDevicesBootedByOrca?(): Promise<void>
  isSessionReusable(info: EmulatorSessionInfo): Promise<boolean>

  /** iOS points are in the portrait device frame unless `axOrientation` is set; Android always follows the rotation. */
  tap(deviceId: string, x: number, y: number, axOrientation?: AxOrientation): Promise<void>
  // Android ignores the iOS gesture URL and uses its own device control channel.
  gesture(deviceId: string, points: EmulatorGesturePoint[], wsUrl: string | null): Promise<void>
  // iOS pastes text a key press cannot make, or all of it with `paste`, through the helper's socket.
  type(deviceId: string, text: string, paste?: boolean): Promise<void>
  key(deviceId: string, key: EmulatorKeyName): Promise<void>
  /** Points the device's hardware keyboard at the host's layout; true when physical keys now match it. */
  syncHardwareKeyboardLayout?(deviceId: string): Promise<boolean>
  restoreHardwareKeyboardLayout?(deviceId: string): Promise<void>
  button(deviceId: string, name: string): Promise<void>
  rotate(deviceId: string, orientation: string): Promise<void>
  exec(deviceId: string, command: string): Promise<unknown>

  /** Installs an app, or saves the file to the device's photo library or downloads. */
  addFile(deviceId: string, filePath: string): Promise<EmulatorAddedFile>
  installApp?(deviceId: string, appPath: string, options?: { reinstall?: boolean }): Promise<void>
  /** `appId` is an Android package or an iOS bundle id. */
  launchApp?(deviceId: string, appId: string, activity?: string): Promise<void>
  setPermission?(
    deviceId: string,
    op: 'grant' | 'revoke' | 'reset',
    packageName: string,
    permission?: string
  ): Promise<void>
  openUrl?(deviceId: string, link: string): Promise<void>
  /** PNG bytes at the device's own resolution. */
  screenshot?(deviceId: string): Promise<Buffer>
  accessibilityTree?(deviceId: string, axUrl?: string): Promise<unknown>
  logcat?(
    deviceId: string,
    options?: { lines?: number; filters?: readonly string[] }
  ): Promise<unknown>
}
