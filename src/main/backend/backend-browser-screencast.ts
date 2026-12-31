import { randomUUID } from 'node:crypto'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_BROWSER_STREAM,
  BACKEND_BROWSER_ANSWER
} from '#shared/backend/backend-runtime-contract'
import type { BrowserGuestDocumentEvent } from '#shared/browser/annotations/browser-guest-document-event'
import type { BrowserSetGrabModeResult } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserScreencastResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../browser/browser-error'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import type { BrowserScreencastStartResult } from '../runtime/browser/screencast/browser-screencast-contracts'
import { createScreencastProxy } from '../runtime/browser/screencast/browser-screencast-proxy'
import type {
  BrowserCommandRequest,
  BrowserCommandReply,
  BrowserServiceRequest
} from './backend-browser-commands'

type Stream = Parameters<RuntimeBrowserCommands['browserScreencast']>[1]
export type ViewerMessage = { id: string; data: BrowserScreencastResult | Uint8Array }
export type GrabViewerMessage = { id: string } & (
  | { event: BrowserGuestDocumentEvent }
  | { armed: BrowserSetGrabModeResult }
)
export const grabViewers = new Map<string, (message: GrabViewerMessage) => void>()
const viewers = new Map<string, (data: ViewerMessage['data']) => Promise<void>>()

export function receiveBrowserViewerMessage(params: unknown) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop browser provider sends viewer messages on this private port.
  const message = params as ViewerMessage | GrabViewerMessage
  return 'data' in message
    ? viewers.get(message.id)?.(message.data)
    : grabViewers.get(message.id)?.(message)
}

export async function startBackendBrowserScreencast(
  control: Pick<BackendPortRpc, 'call'>,
  shutdown: AbortSignal,
  request: BrowserCommandRequest,
  stream: Stream
): Promise<BrowserScreencastStartResult> {
  const id = randomUUID()
  const cancel = new AbortController()
  const signal = AbortSignal.any([
    shutdown,
    cancel.signal,
    ...(stream.signal ? [stream.signal] : [])
  ])
  const ready = Promise.withResolvers<BrowserScreencastStartResult['ready']>()
  let delivered: (() => void) | undefined
  const proxy = createScreencastProxy(stream, () => {
    delivered?.()
    delivered = undefined
  })
  viewers.set(id, async (data) => {
    if (signal.aborted) {
      return
    }
    if (data instanceof Uint8Array) {
      const frame = Promise.withResolvers<void>()
      delivered = frame.resolve
      proxy.deliverFrame(data)
      return frame.promise
    }
    if (data.type === 'ready') {
      ready.resolve(data)
    } else {
      proxy.emit(data)
    }
  })
  const timer = setTimeout(() => {
    ready.reject(new BrowserError('browser_timeout', 'Browser screencast timed out.'))
    cancel.abort()
  }, 30_000)
  timer.unref()
  const { pairedDeviceId, isBotShare } = stream
  const start: BrowserCommandRequest = { ...request, viewer: { id, pairedDeviceId, isBotShare } }
  const done = control
    .call(BACKEND_BROWSER_STREAM, start, signal, { idleExempt: true })
    .then((reply) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop command handler returns this envelope.
      const result = reply as BrowserCommandReply
      if (!result.ok) {
        ready.reject(new BrowserError(result.code, result.message, result.data))
      } else {
        ready.reject(
          new BrowserError('browser_unavailable', 'Browser screencast ended before ready.')
        )
      }
    }, ready.reject)
    .finally(() => {
      viewers.delete(id)
      proxy.stop()
    })
  const event = await ready.promise.finally(() => clearTimeout(timer))
  return proxy.start(
    event,
    done,
    () => cancel.abort(),
    (seq) => {
      const ack: BrowserServiceRequest = {
        service: 'browser.screencast.ack',
        args: [event.subscriptionId, stream.pairedDeviceId, seq],
        caller: request.caller
      }
      void control.call(BACKEND_BROWSER_ANSWER, ack, signal).catch(() => {})
    }
  )
}
