import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import type { CodexAppServerConnectionHandlers } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'

/** A request with no answer, and no other frame from the server, for this long means it hung. */
export const CODEX_SHARED_SERVER_HUNG_MS = 120_000

export type CodexHungRequestEntry<Owner = unknown> = {
  readonly owner: Owner | undefined
  readonly request: Promise<unknown>
}

/** Opens a shared server that retires itself once it stops answering: a request stays
 *  outstanding while no frame arrives. Its chats end as an unexpected exit and each reconnects
 *  to a fresh server on its next message. */
export function retiringHungCodexServers<Owner = unknown>(
  connect: typeof spawnCodexAppServerConnection,
  watchOptions?: {
    getRequestOwner?: () => Owner | undefined
    getRequestPromise?: () => Promise<unknown> | undefined
    onSilence?: () => void
    onHung?: (method: string, entries: readonly CodexHungRequestEntry<Owner>[]) => void
  }
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers = {}, spawnImpl) => {
    let frames = 0
    type InFlight = {
      method: string
      entry: CodexHungRequestEntry<Owner>
      sentAt: number
    }
    const inFlight = new Set<InFlight>()
    // A transport timeout can still prove silence until the next server frame.
    const timedOut = new Set<InFlight>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastSendAt = 0
    let silentMethod: string | undefined
    let oldestTimeout: InFlight | undefined

    const clearAll = (): void => {
      clearTimeout(timer)
      timer = undefined
      silentMethod = undefined
      inFlight.clear()
      timedOut.clear()
      oldestTimeout = undefined
    }
    const takeHung = (sentThrough: number): CodexHungRequestEntry<Owner>[] => {
      const entries: CodexHungRequestEntry<Owner>[] = []
      for (const requests of [inFlight, timedOut]) {
        for (const request of requests) {
          if (request.sentAt <= sentThrough) {
            requests.delete(request)
            entries.push(request.entry)
          }
        }
      }
      return entries
    }
    const reportHung = (method: string, entries: CodexHungRequestEntry<Owner>[]): void => {
      if (watchOptions?.onHung) {
        watchOptions.onHung(method, entries)
      } else {
        console.warn(
          `[codex-shared-server] pid ${connection.pid ?? '?'} answered nothing for ${CODEX_SHARED_SERVER_HUNG_MS} ms after ${method}; retiring it`
        )
        void connection.close()
      }
    }
    const arm = (delay = CODEX_SHARED_SERVER_HUNG_MS): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (connection.closed) {
          clearAll()
          return
        }
        const oldestLive = inFlight.values().next().value
        const oldest =
          oldestLive && (!oldestTimeout || oldestLive.sentAt <= oldestTimeout.sentAt)
            ? oldestLive
            : oldestTimeout
        if (!oldest) {
          return
        }
        const now = Date.now()
        const untilFirstHang = oldest.sentAt + CODEX_SHARED_SERVER_HUNG_MS - now
        if (untilFirstHang > 0) {
          arm(untilFirstHang)
          return
        }
        const method = silentMethod ?? oldest.method
        const remaining = lastSendAt + CODEX_SHARED_SERVER_HUNG_MS - now
        if (remaining > 0 && watchOptions?.onHung) {
          // Drain at the silence deadline, but give the youngest send its full watch window.
          if (silentMethod === undefined) {
            silentMethod = method
            watchOptions.onSilence?.()
          }
          arm(remaining)
          return
        }
        silentMethod = undefined
        const hung = takeHung(Infinity)
        oldestTimeout = undefined
        reportHung(method, hung)
      }, delay)
      timer.unref?.()
    }
    const receivedFrame = (deliver?: () => void): void => {
      frames += 1
      const method = silentMethod
      const hung = method === undefined ? [] : takeHung(Date.now() - CODEX_SHARED_SERVER_HUNG_MS)
      silentMethod = undefined
      timedOut.clear()
      oldestTimeout = undefined
      clearTimeout(timer)
      timer = undefined
      if (inFlight.size > 0) {
        arm()
      }
      deliver?.()
      // Route the frame's work before retirement evaluates whether the leases are safe to close.
      if (method !== undefined && !connection.closed) {
        reportHung(method, hung)
      }
    }
    const heard =
      <A extends unknown[]>(handler?: (...args: A) => void) =>
      (...args: A): void =>
        receivedFrame(() => handler?.(...args))
    const connection = await connect(
      launch,
      {
        ...handlers,
        onNotification: heard(handlers.onNotification),
        onServerRequest: heard(handlers.onServerRequest),
        onUnhandledFrame: heard(handlers.onUnhandledFrame),
        onClose: (error) => {
          clearAll()
          handlers.onClose?.(error)
        },
        onExit: (error, exit) => {
          clearAll()
          handlers.onExit?.(error, exit)
        }
      } satisfies CodexAppServerConnectionHandlers,
      spawnImpl
    )
    const close = connection.close.bind(connection)
    connection.close = () => {
      clearAll()
      return close()
    }
    const send = connection.request.bind(connection)
    connection.request = (method, params, options = {}) => {
      const owner = watchOptions?.getRequestOwner?.()
      const trackedPromise = watchOptions?.getRequestPromise?.()
      const framesBefore = frames
      const sent = send(method, params, options)
      if (connection.closed) {
        return sent
      }
      lastSendAt = Date.now()
      const request: InFlight = {
        method,
        entry: { owner, request: trackedPromise ?? sent },
        sentAt: lastSendAt
      }
      inFlight.add(request)
      if (!timer || silentMethod !== undefined) {
        arm()
      }
      const replied = (): void => {
        inFlight.delete(request)
        receivedFrame()
      }
      // A reply settles the request; the transport's own timeout is no frame (it also calls onReply).
      sent.then(replied, (error: unknown) => {
        if (error instanceof CodexAppServerTimeoutError) {
          if (inFlight.delete(request) && frames === framesBefore) {
            timedOut.add(request)
            if (!oldestTimeout || request.sentAt < oldestTimeout.sentAt) {
              oldestTimeout = request
            }
          }
          if (inFlight.size === 0 && timedOut.size === 0 && silentMethod === undefined) {
            clearAll()
          }
        } else {
          replied()
        }
      })
      return sent
    }
    return connection
  }
}
