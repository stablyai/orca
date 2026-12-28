import { ipcRenderer } from 'electron'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import { coreIpc, subscribeCore } from '../core-ipc'
import { backendUsageTransport, onPortOpen } from '../../usage/backend-port-client'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'
import type { PreloadApi } from '../../api-types'

type Stream = { streamId: string }
type StreamError = Stream & { message: string }
const streams = new Set<string>()
const errorListeners = new Set<(error: StreamError) => void>()

if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
  backendUsageTransport.onConnectionChanged((connected) => {
    if (connected || !streams.size) {
      return
    }
    const ended = [...streams]
    streams.clear()
    for (const streamId of ended) {
      for (const listener of errorListeners) {
        listener({ streamId, message: 'Stream disconnected' })
      }
    }
  })
}

function start(channel: string, args: unknown): Promise<Stream> {
  const pending: Promise<Stream> = coreIpc.invoke(channel, args)
  if (!ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
    return pending
  }
  return pending.then((result) => {
    streams.add(result.streamId)
    return result
  })
}

function stop(channel: string, args: Stream): Promise<void> {
  if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
    streams.delete(args.streamId)
    return coreIpc.invoke(channel, args).catch(() => {})
  }
  return ipcRenderer.invoke(channel, args)
}

export const emulatorApi = {
  ...(ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && {
    onFrameStreamReset: (listener: () => void) =>
      onPortOpen((replacement) => {
        if (replacement) {
          listener()
        }
      })
  }),
  startFrameStream: (args: {
    streamUrl: string
    streamKey?: string
  }): Promise<{
    streamId: string
  }> => start('emulator:frameStreamStart', args),
  stopFrameStream: (args: { streamId: string }): Promise<void> =>
    stop('emulator:frameStreamStop', args),
  onFrameStreamFrame: (
    callback: (data: { streamId: string; bytes: ArrayBuffer }) => void
  ): (() => void) => {
    return subscribeCore('emulator:frameStreamFrame', callback)
  },
  onFrameStreamError: (
    callback: (data: { streamId: string; message: string }) => void
  ): (() => void) => {
    const off = subscribeCore('emulator:frameStreamError', callback)
    errorListeners.add(callback)
    return () => {
      errorListeners.delete(callback)
      off()
    }
  },
  startVideoStream: (args: {
    deviceId: string
    streamId: string
    streamUrl?: string
  }): Promise<{ streamId: string }> => start('emulator:videoStreamStart', args),
  stopVideoStream: (args: { streamId: string }): Promise<void> =>
    stop('emulator:videoStreamStop', args),
  onVideoStreamMeta: (
    callback: (data: {
      streamId: string
      deviceId: string
      meta: { codecId: string; width: number; height: number }
    }) => void
  ): (() => void) => {
    return subscribeCore('emulator:videoStreamMeta', callback)
  },
  sendScrcpyTouch: (touch: {
    deviceId: string
    type: 'begin' | 'move' | 'end'
    x: number
    y: number
  }): void => {
    if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
      void coreIpc.invoke('emulator:scrcpyTouch', touch).catch(() => {})
    } else {
      ipcRenderer.send('emulator:scrcpyTouch', touch)
    }
  },
  sendScrcpyKeyboard: (
    input:
      | { deviceId: string; text: string; paste?: boolean; hid?: { usage: number; shift: boolean } }
      | { deviceId: string; key: string; shift: boolean; hid?: { usage: number; shift: boolean } }
  ): Promise<boolean> => coreIpc.invoke('emulator:scrcpyKeyboard', input),
  onVideoStreamFrame: (
    callback: (data: {
      streamId: string
      deviceId: string
      config: boolean
      keyFrame: boolean
      bytes: ArrayBuffer
    }) => void
  ): (() => void) => {
    return subscribeCore('emulator:videoStreamFrame', callback)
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
