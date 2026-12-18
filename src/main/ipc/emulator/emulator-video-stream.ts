import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { AvccFrameStream } from '../../emulator/avcc-frame-stream'
import { scrcpyVideoRegistry } from '../../emulator/scrcpy-video-registry'
import { emulatorProbe } from '../../emulator/emulator-probe'
import {
  simulatorClipboardSyncTicket,
  watchSimulatorClipboard
} from '../../emulator/simulator-host-clipboard'
import { isTrustedClipboardTextSender } from '../../window/clipboard/clipboard-ipc-sender-trust'
import { pairedForwardAvccUrl } from '../../emulator/paired-emulator-video-url'
import { errorMessage } from '../../../shared/errors/error-message'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'

export function registerEmulatorVideoStreamHandlers(
  resolveIosVideoStreamUrl: (deviceId: string, streamUrl?: string) => string | null | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  type Subscription = {
    owner: WebContents
    unsubscribe: () => void
    disposeLifetime: () => void
    startTimer: ReturnType<typeof setTimeout> | null
  }
  const subscriptions = new Map<string, Subscription>()

  const stopSubscription = (streamId: string, owner?: WebContents): void => {
    const subscription = subscriptions.get(streamId)
    if (!subscription || (owner && subscription.owner !== owner)) {
      return
    }
    subscriptions.delete(streamId)
    if (subscription.startTimer !== null) {
      clearTimeout(subscription.startTimer)
    }
    subscription.disposeLifetime()
    subscription.unsubscribe()
  }

  ipc.handle(
    'emulator:videoStreamStart',
    (event, args: { deviceId: string; streamId?: string; streamUrl?: string }) => {
      const owner = event.sender
      if (!BrowserWindow.fromWebContents(owner)) {
        throw new Error('Emulator video stream must originate from a BrowserWindow.')
      }
      if (typeof args?.deviceId !== 'string') {
        throw new Error('Emulator video stream requires a deviceId string.')
      }
      emulatorProbe('video.subscribe', { deviceId: args.deviceId })
      const streamId = args.streamId ?? randomUUID()
      const existing = subscriptions.get(streamId)
      if (existing && existing.owner !== owner) {
        throw new Error('Video stream id is already in use by another renderer')
      }
      stopSubscription(streamId, owner)
      const lifetime = abortWhenRendererGone(owner)
      const onRendererGone = (): void => stopSubscription(streamId, owner)
      const pendingSubscription: Subscription = {
        owner,
        unsubscribe: () => {},
        disposeLifetime: () => {
          lifetime.signal.removeEventListener('abort', onRendererGone)
          lifetime.dispose()
        },
        startTimer: null
      }
      subscriptions.set(streamId, pendingSubscription)
      lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
      pendingSubscription.startTimer = setTimeout(() => {
        pendingSubscription.startTimer = null
        if (owner.isDestroyed() || subscriptions.get(streamId) !== pendingSubscription) {
          return
        }
        const streamUrl = typeof args.streamUrl === 'string' ? args.streamUrl : undefined
        const iosVideoStreamUrl = resolveIosVideoStreamUrl(args.deviceId, streamUrl)
        if (iosVideoStreamUrl) {
          const fail = (message: string): void => {
            stopSubscription(streamId, owner)
            if (!owner.isDestroyed()) {
              owner.send('emulator:frameStreamError', { streamId, message })
            }
          }
          // simctl only reaches simulators on this computer, not a paired server's, and only a window
          // allowed to write clipboard text may sync. Synced from the first keyframe, the first picture
          // the pane can show; an error releases the watch.
          const ticket =
            pairedForwardAvccUrl(streamUrl) === null && isTrustedClipboardTextSender(event)
              ? simulatorClipboardSyncTicket()
              : null
          let unwatchClipboard: (() => void) | null = null
          const stream = new AvccFrameStream(iosVideoStreamUrl, {
            onFrame: (frame) => {
              if (!owner.isDestroyed()) {
                if (
                  ticket !== null &&
                  !frame.config &&
                  frame.keyFrame &&
                  !unwatchClipboard &&
                  subscriptions.get(streamId) === pendingSubscription
                ) {
                  unwatchClipboard = watchSimulatorClipboard(args.deviceId, ticket)
                }
                owner.send('emulator:videoStreamFrame', {
                  streamId,
                  deviceId: args.deviceId,
                  ...frame
                })
              }
            },
            onError: fail
          })
          pendingSubscription.unsubscribe = () => {
            stream.stop()
            unwatchClipboard?.()
            unwatchClipboard = null
          }
          try {
            stream.start()
          } catch (error) {
            fail(errorMessage(error))
          }
          return
        }
        const unsubscribe = scrcpyVideoRegistry.subscribe(args.deviceId, (videoEvent) => {
          if (owner.isDestroyed()) {
            return
          }
          if (videoEvent.type === 'end') {
            stopSubscription(streamId, owner)
            // Shares the MJPEG error channel; the renderer matches it by stream id.
            owner.send('emulator:frameStreamError', {
              streamId,
              message: 'The Android video stream ended.'
            })
          } else if (videoEvent.type === 'meta') {
            owner.send('emulator:videoStreamMeta', {
              streamId,
              deviceId: args.deviceId,
              meta: videoEvent.meta
            })
          } else {
            owner.send('emulator:videoStreamFrame', {
              streamId,
              deviceId: args.deviceId,
              ...videoEvent.frame
            })
          }
        })
        pendingSubscription.unsubscribe = unsubscribe
      }, 0)
      return { streamId }
    }
  )

  ipc.handle('emulator:videoStreamStop', (event, args: { streamId: string }) => {
    stopSubscription(args.streamId, event.sender)
  })
}
