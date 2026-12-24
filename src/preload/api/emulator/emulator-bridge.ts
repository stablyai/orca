import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'
import type { PreloadApi } from '../../api-types'

export const emulatorApi = {
  deviceShare: (args: {
    device: string
    backend?: 'android' | 'ios'
    action: 'start' | 'status' | 'stop'
    environment?: string
    name?: string
  }) => ipcRenderer.invoke('emulator:deviceShare', args),
  startFrameStream: (args: {
    streamUrl: string
    streamKey?: string
  }): Promise<{
    streamId: string
  }> => ipcRenderer.invoke('emulator:frameStreamStart', args),
  stopFrameStream: (args: { streamId: string }): Promise<void> =>
    ipcRenderer.invoke('emulator:frameStreamStop', args),
  onFrameStreamFrame: (
    callback: (data: { streamId: string; bytes: ArrayBuffer }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { streamId: string; bytes: ArrayBuffer }
    ) => callback(data)
    return subscribeToIpc('emulator:frameStreamFrame', listener)
  },
  onFrameStreamError: (
    callback: (data: { streamId: string; message: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { streamId: string; message: string }
    ) => callback(data)
    return subscribeToIpc('emulator:frameStreamError', listener)
  },
  startVideoStream: (args: {
    deviceId: string
    streamId: string
    streamUrl?: string
  }): Promise<{ streamId: string }> => ipcRenderer.invoke('emulator:videoStreamStart', args),
  stopVideoStream: (args: { streamId: string }): Promise<void> =>
    ipcRenderer.invoke('emulator:videoStreamStop', args),
  onVideoStreamMeta: (
    callback: (data: {
      streamId: string
      deviceId: string
      meta: { codecId: string; width: number; height: number }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        streamId: string
        deviceId: string
        meta: { codecId: string; width: number; height: number }
      }
    ) => callback(data)
    return subscribeToIpc('emulator:videoStreamMeta', listener)
  },
  sendScrcpyTouch: (touch: {
    deviceId: string
    type: 'begin' | 'move' | 'end'
    x: number
    y: number
  }): void => ipcRenderer.send('emulator:scrcpyTouch', touch),
  sendScrcpyKeyboard: (
    input:
      | { deviceId: string; text: string; paste?: boolean; hid?: { usage: number; shift: boolean } }
      | { deviceId: string; key: string; shift: boolean; hid?: { usage: number; shift: boolean } }
  ): Promise<boolean> => ipcRenderer.invoke('emulator:scrcpyKeyboard', input),
  onVideoStreamFrame: (
    callback: (data: {
      streamId: string
      deviceId: string
      config: boolean
      keyFrame: boolean
      bytes: ArrayBuffer
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        streamId: string
        deviceId: string
        config: boolean
        keyFrame: boolean
        bytes: ArrayBuffer
      }
    ) => callback(data)
    return subscribeToIpc('emulator:videoStreamFrame', listener)
  },
  onPaneFocus: (callback: (data: { worktreeId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { worktreeId: string }) =>
      callback(data)
    return subscribeToIpc('emulator:pane-focus', listener)
  },
  onAutoAttach: (
    callback: (data: {
      worktreeId: string
      info: { deviceUdid: string; streamUrl: string; wsUrl: string; axUrl?: string }
      openTab?: boolean
      split?: EmulatorTabSplit
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        worktreeId: string
        info: { deviceUdid: string; streamUrl: string; wsUrl: string; axUrl?: string }
        openTab?: boolean
        split?: EmulatorTabSplit
      }
    ) => callback(data)
    return subscribeToIpc('ui:emulatorAutoAttach', listener)
  },
  onSessionEnded: (
    callback: (data: { worktreeId: string; deviceUdid: string; deviceStopped: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { worktreeId: string; deviceUdid: string; deviceStopped: boolean }
    ) => callback(data)
    return subscribeToIpc('emulator:session-ended', listener)
  }
} satisfies PreloadApi['emulator']
