import type { RefObject } from 'react'
import type { EmulatorKeyboardCapture } from '../input/emulator-keyboard-submenu'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'
import type {
  DeviceFrameStyle,
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation
} from './emulator-device-frame-layout'
export type EmulatorDeviceFrameProps = {
  worktreeId: string | null
  deviceId?: string
  previewUrl?: string
  wsUrl?: string
  streamKey?: string
  deviceName?: string
  loading: boolean
  isLive: boolean
  visualOrientation: EmulatorDeviceVisualOrientation
  reportedOrientationRef: RefObject<EmulatorStreamOrientation | null>
  keyboardCaptureRef: RefObject<EmulatorKeyboardCapture | null>
  frameStyle: DeviceFrameStyle
  /** False when backgrounded; parks the stream with the pane's visibility. */
  isActive: boolean
  onTap: (x: number, y: number) => void
  onGesture: (points: EmulatorGesturePoint[]) => void
  onStreamLost?: (message?: string) => void
}
