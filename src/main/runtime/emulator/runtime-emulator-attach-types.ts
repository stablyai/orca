import type { AndroidViewerAccess } from '../../emulator/android/android-viewer-grants'
import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSplitRequest } from './emulator-tabs'
import type { EmulatorBackendKind, EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { EmulatorSelectionRequired } from '../../../shared/emulator/emulator-opening-preferences'
export type RuntimeEmulatorAttachParams = {
  device?: string
  /** Request the H.264 transport for an Android session on a paired desktop. */
  pairedAndroidVideo?: boolean
  androidAudience?: {
    peer: string
    access(device: ListedDevice, workspace?: string): AndroidViewerAccess
  }
  /** Renderer for an AVD this attach boots; absent follows the host's setting. */
  gpu?: AndroidGpuMode
  /** Only devices of this backend. */
  backend?: EmulatorBackendKind
  worktree?: string
  focus?: boolean
  userInitiated?: boolean
  split?: EmulatorSplitRequest
}
export type RuntimeEmulatorAttachResult = {
  access?: AndroidViewerAccess
  attached: boolean
  info?: EmulatorSessionInfo
  selectionRequired?: EmulatorSelectionRequired
}

export type ListedDevice = Awaited<ReturnType<EmulatorBridge['listAllDevices']>>[number]
