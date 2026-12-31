import type { WebContents } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { MjpegFrameStream } from '../../emulator/mjpeg-frame-stream'
import {
  simulatorClipboardSyncTicket,
  watchSimulatorClipboard
} from '../../emulator/simulator-host-clipboard'
import type { EmulatorSenderTrust } from './emulator-handler-group'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'

type FrameStreamSession = {
  owner: WebContents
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
  ipc: IpcHandleRegistrar,
  { isWindow, isTrustedClipboardSender }: EmulatorSenderTrust
): void {
  ipc.handle(
    'emulator:frameStreamStart',
    (event, args: { streamUrl: string; streamKey?: string }): { streamId: string } => {
      const owner = event.sender
      if (!isWindow(owner)) {
        throw new Error('Emulator frame stream must originate from a BrowserWindow.')
      }

      const streamId = randomUUID()
      // Only a full-trust window's pane may sync; a reconnect reuses this ticket.
      const ticket = isTrustedClipboardSender(event) ? simulatorClipboardSyncTicket() : null
      // The pane falls back to MJPEG when H.264 fails; a paired server's URL resolves to no local simulator.
      const udid =
        ticket !== null && typeof args.streamUrl === 'string'
          ? resolveIosDeviceForStreamUrl(args.streamUrl)
          : null
      // Synced only while frames arrive: a stream that ended or errored is not showing the simulator.
      let unwatchClipboard: (() => void) | null = null
      const releaseClipboard = (): void => {
        unwatchClipboard?.()
        unwatchClipboard = null
      }
      // The host owns MJPEG sockets so Chromium NetworkService restarts cannot interrupt long-lived streams.
      const stream = new MjpegFrameStream(
        args.streamUrl,
        {
          onEnd: releaseClipboard,
          onError: (message) => {
            releaseClipboard()
            if (sessions.has(streamId) && !owner.isDestroyed()) {
              owner.send('emulator:frameStreamError', { streamId, message })
            }
          },
          onFrame: (frame) => {
            if (sessions.has(streamId) && !owner.isDestroyed()) {
              if (udid && ticket !== null && !unwatchClipboard) {
                unwatchClipboard = watchSimulatorClipboard(udid, ticket)
              }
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
      sessions.set(streamId, {
        owner,
        stream,
        disposeLifetime: () => {
          lifetime.signal.removeEventListener('abort', onRendererGone)
          lifetime.dispose()
        },
        unwatchClipboard: releaseClipboard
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

  ipc.handle('emulator:frameStreamStop', (event, args: { streamId: string }) => {
    if (sessions.get(args.streamId)?.owner === event.sender) {
      stopFrameStream(args.streamId)
    }
  })
}
