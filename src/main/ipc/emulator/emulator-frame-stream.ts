import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { MjpegFrameStream } from '../../emulator/mjpeg-frame-stream'
import { watchSimulatorClipboard } from '../../emulator/simulator-host-clipboard'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'

type FrameStreamSession = {
  stream: MjpegFrameStream
  disposeLifetime: () => void
  unwatchClipboard: () => void
}

const sessions = new Map<string, FrameStreamSession>()

function stopFrameStream(streamId: string): void {
  const session = sessions.get(streamId)
  if (!session) {
    return
  }
  sessions.delete(streamId)
  session.disposeLifetime()
  session.stream.stop()
  session.unwatchClipboard()
}

function frameToArrayBuffer(frame: Buffer<ArrayBufferLike>): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(frame.byteLength)
  new Uint8Array(arrayBuffer).set(frame)
  return arrayBuffer
}

export function registerEmulatorFrameStreamHandlers(
  resolveIosDeviceForStreamUrl: (streamUrl: string) => string | null | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'emulator:frameStreamStart',
    (event, args: { streamUrl: string; streamKey?: string }): { streamId: string } => {
      const owner = event.sender
      const ownerWindow = BrowserWindow.fromWebContents(owner)
      if (!ownerWindow) {
        throw new Error('Emulator frame stream must originate from a BrowserWindow.')
      }

      const streamId = randomUUID()
      // Main owns MJPEG sockets so Chromium NetworkService restarts cannot interrupt long-lived streams.
      const stream = new MjpegFrameStream(
        args.streamUrl,
        {
          onError: (message) => {
            if (sessions.has(streamId) && !owner.isDestroyed()) {
              owner.send('emulator:frameStreamError', { streamId, message })
            }
          },
          onFrame: (frame) => {
            if (sessions.has(streamId) && !owner.isDestroyed()) {
              owner.send('emulator:frameStreamFrame', {
                streamId,
                bytes: frameToArrayBuffer(frame)
              })
            }
          }
        },
        args.streamKey
      )

      const lifetime = abortWhenRendererGone(owner)
      const onRendererGone = (): void => stopFrameStream(streamId)
      // The pane falls back to MJPEG when H.264 fails; a paired server's URL resolves to no local simulator.
      const udid =
        typeof args.streamUrl === 'string' ? resolveIosDeviceForStreamUrl(args.streamUrl) : null
      sessions.set(streamId, {
        stream,
        disposeLifetime: () => {
          lifetime.signal.removeEventListener('abort', onRendererGone)
          lifetime.dispose()
        },
        unwatchClipboard: udid ? watchSimulatorClipboard(udid) : () => {}
      })
      lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
      try {
        stream.start()
      } catch (error) {
        stopFrameStream(streamId)
        throw error
      }
      return { streamId }
    }
  )

  ipc.handle('emulator:frameStreamStop', (_event, args: { streamId: string }) => {
    stopFrameStream(args.streamId)
  })
}
