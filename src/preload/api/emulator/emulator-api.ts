import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'

export type EmulatorApi = {
  deviceShare: (args: {
    device: string
    backend?: 'android' | 'ios'
    action: 'start' | 'status' | 'stop'
    environment?: string
    name?: string
  }) => Promise<string | null>
  onPaneFocus: (callback: (data: { worktreeId: string }) => void) => () => void
  onAutoAttach: (
    callback: (data: {
      worktreeId: string
      info: { deviceUdid: string; streamUrl: string; wsUrl: string; axUrl?: string }
      /** False: only a pane already showing this workspace's simulator takes the session. */
      openTab?: boolean
      split?: EmulatorTabSplit
    }) => void
  ) => () => void
  /** A shutdown or kill ended this workspace's session; `deviceStopped` is false for a kill. */
  onSessionEnded: (
    callback: (data: { worktreeId: string; deviceUdid: string; deviceStopped: boolean }) => void
  ) => () => void
  startFrameStream: (args: { streamUrl: string; streamKey?: string }) => Promise<{
    streamId: string
  }>
  stopFrameStream: (args: { streamId: string }) => Promise<void>
  onFrameStreamFrame: (
    callback: (data: { streamId: string; bytes: ArrayBuffer }) => void
  ) => () => void
  onFrameStreamError: (
    callback: (data: { streamId: string; message: string }) => void
  ) => () => void
  /** `streamUrl`: the pane's iOS stream, which names a paired server's simulator through a forward. */
  startVideoStream: (args: {
    deviceId: string
    streamId: string
    streamUrl?: string
  }) => Promise<{ streamId: string }>
  stopVideoStream: (args: { streamId: string }) => Promise<void>
  onVideoStreamMeta: (
    callback: (data: {
      streamId: string
      deviceId: string
      meta: { codecId: string; width: number; height: number }
    }) => void
  ) => () => void
  sendScrcpyTouch: (touch: {
    deviceId: string
    type: 'begin' | 'move' | 'end'
    x: number
    y: number
  }) => void
  /** Resolves false when the device has no live scrcpy control socket. */
  sendScrcpyKeyboard: (
    input:
      | { deviceId: string; text: string; paste?: boolean; hid?: { usage: number; shift: boolean } }
      | { deviceId: string; key: string; shift: boolean; hid?: { usage: number; shift: boolean } }
  ) => Promise<boolean>
  onVideoStreamFrame: (
    callback: (data: {
      streamId: string
      deviceId: string
      config: boolean
      keyFrame: boolean
      bytes: ArrayBuffer
    }) => void
  ) => () => void
}
