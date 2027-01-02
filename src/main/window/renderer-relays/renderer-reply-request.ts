import { randomUUID } from 'node:crypto'

import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import { abortWhenRendererGone } from '../../ipc/renderer-requests/renderer-lifetime-abort'
import {
  isFanoutEventSource,
  type RendererRelayWindow,
  type RendererReplyEvent,
  type RendererReplySource
} from './renderer-reply-source'

type ReplyHandler = (event: RendererReplyEvent, reply: unknown) => void
type ChannelRoutes = { routes: Map<string, ReplyHandler>; release: () => void }
const routesBySource = new WeakMap<RendererReplySource, Map<string, ChannelRoutes>>()

/** One listener per (replySource, replyChannel), routing each reply to its request by id. */
function routeReply(
  replySource: RendererReplySource,
  channel: string,
  requestId: string,
  handler: ReplyHandler
): () => void {
  let byChannel = routesBySource.get(replySource)
  if (!byChannel) {
    byChannel = new Map()
    routesBySource.set(replySource, byChannel)
  }
  let entry = byChannel.get(channel)
  if (!entry) {
    const routes = new Map<string, ReplyHandler>()
    entry = {
      routes,
      release: addFanoutListener(
        replySource,
        channel,
        (event: RendererReplyEvent, reply: unknown) => {
          const id =
            reply && typeof reply === 'object' && 'requestId' in reply ? reply.requestId : undefined
          if (typeof id === 'string') {
            routes.get(id)?.(event, reply)
          }
        }
      )
    }
    byChannel.set(channel, entry)
  }
  const active = entry
  active.routes.set(requestId, handler)
  return () => {
    active.routes.delete(requestId)
    if (active.routes.size === 0 && byChannel.get(channel) === active) {
      byChannel.delete(channel)
      active.release()
    }
  }
}

/** Sends one request to the window and resolves with the reply its own renderer sends; rejects when it goes away or times out. */
export function requestRendererReply<TReply extends { requestId: string }>(
  mainWindow: RendererRelayWindow,
  options: {
    requestId?: string
    requestChannel: string
    replyChannel: string
    replySource: RendererReplySource
    payload: object
    timeoutMs: number
    timeoutError: string
    signal?: AbortSignal
    abortError?: string
  }
): Promise<TReply> {
  if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return Promise.reject(new Error('renderer_unavailable'))
  }
  const abortError = options.abortError ?? 'renderer_request_cancelled'
  if (options.signal?.aborted) {
    return Promise.reject(new Error(abortError))
  }
  const webContents = mainWindow.webContents
  const targetWebContentsId = webContents.id
  const requestId = options.requestId ?? randomUUID()
  return new Promise<TReply>((resolve, reject) => {
    let settled = false
    const releaseListeners: (() => void)[] = []
    const finish = (error: Error | null, reply?: TReply): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      for (const release of releaseListeners) {
        release()
      }
      if (reply) {
        resolve(reply)
      } else {
        reject(error)
      }
    }
    const onRendererUnavailable = (): void => finish(new Error('renderer_unavailable'))
    const onAbort = (): void => finish(new Error(abortError))
    const timeout = setTimeout(() => finish(new Error(options.timeoutError)), options.timeoutMs)
    const onReply: ReplyHandler = (event, reply) => {
      // Visible request IDs confer no authority; only the targeted window can answer.
      if (event.sender.id !== targetWebContentsId) {
        return
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply arrived on this request's own channel with its id, from its own window; callers type the reply they asked for.
      finish(null, reply as TReply)
    }
    const lifetime = abortWhenRendererGone(webContents)
    lifetime.signal.addEventListener('abort', onRendererUnavailable, { once: true })
    releaseListeners.push(
      lifetime.dispose,
      () => lifetime.signal.removeEventListener('abort', onRendererUnavailable),
      routeReply(options.replySource, options.replyChannel, requestId, onReply)
    )
    if (isFanoutEventSource(mainWindow)) {
      releaseListeners.push(addFanoutListener(mainWindow, 'closed', onRendererUnavailable))
    }
    if (options.signal) {
      const signal = options.signal
      signal.addEventListener('abort', onAbort, { once: true })
      releaseListeners.push(() => signal.removeEventListener('abort', onAbort))
    }
    try {
      webContents.send(options.requestChannel, { ...options.payload, requestId })
    } catch {
      finish(new Error('renderer_unavailable'))
    }
  })
}
