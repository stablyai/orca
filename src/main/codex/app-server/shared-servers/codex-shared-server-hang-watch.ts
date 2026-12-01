import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import type { CodexAppServerConnectionHandlers } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'

/** A request with no answer, and no other frame from the server, for this long means it hung. */
export const CODEX_SHARED_SERVER_HUNG_MS = 120_000

/** Opens a shared server that retires itself once it stops answering: a request stays
 *  outstanding while no frame arrives. Its chats end as an unexpected exit and each reconnects
 *  to a fresh server on its next message. */
export function retiringHungCodexServers<Owner = unknown>(
  connect: typeof spawnCodexAppServerConnection,
  watchOptions?: {
    getRequestOwner?: () => Owner | undefined
    getRequestPromise?: () => Promise<unknown> | undefined
    onHung?: (method: string, owner: Owner | undefined, request: Promise<unknown>) => void
  }
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers = {}, spawnImpl) => {
    let frames = 0
    type InFlight = {
      method: string
      owner: Owner | undefined
      tracked: Promise<unknown>
      startedAt: number
    }
    const inFlight = new Set<InFlight>()
    const heard =
      <A extends unknown[]>(handler?: (...args: A) => void) =>
      (...args: A): void => {
        frames += 1
        handler?.(...args)
      }
    const connection = await connect(
      launch,
      {
        ...handlers,
        onNotification: heard(handlers.onNotification),
        onServerRequest: heard(handlers.onServerRequest),
        onUnhandledFrame: heard(handlers.onUnhandledFrame),
        onExit: (error, exit) => {
          inFlight.clear()
          handlers.onExit?.(error, exit)
        }
      } satisfies CodexAppServerConnectionHandlers,
      spawnImpl
    )
    const send = connection.request.bind(connection)
    connection.request = (method, params, options = {}) => {
      const owner = watchOptions?.getRequestOwner?.()
      const trackedPromise = watchOptions?.getRequestPromise?.()
      const framesBefore = frames
      const sent = send(method, params, options)
      const tracked = trackedPromise ?? sent
      const entry: InFlight = { method, owner, tracked, startedAt: Date.now() }
      inFlight.add(entry)
      const timer = setTimeout(() => {
        if (frames === framesBefore && !connection.closed) {
          if (watchOptions?.onHung) {
            const now = Date.now()
            const expired = [...inFlight].filter(
              (item) => item === entry || now - item.startedAt >= CODEX_SHARED_SERVER_HUNG_MS
            )
            for (const item of expired) {
              inFlight.delete(item)
              watchOptions.onHung(item.method, item.owner, item.tracked)
            }
          } else {
            inFlight.delete(entry)
            console.warn(
              `[codex-shared-server] pid ${connection.pid ?? '?'} answered nothing for ${CODEX_SHARED_SERVER_HUNG_MS} ms after ${method}; retiring it`
            )
            void connection.close()
          }
        }
      }, CODEX_SHARED_SERVER_HUNG_MS)
      timer.unref?.()
      // A reply settles the request; the transport's own timeout is no frame (it also calls onReply).
      sent.then(
        () => {
          frames += 1
          inFlight.delete(entry)
          clearTimeout(timer)
        },
        (error: unknown) => {
          if (!(error instanceof CodexAppServerTimeoutError)) {
            frames += 1
            inFlight.delete(entry)
            clearTimeout(timer)
          }
        }
      )
      return sent
    }
    return connection
  }
}
