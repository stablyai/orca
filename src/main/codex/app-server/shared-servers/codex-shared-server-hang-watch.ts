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
    onHung?: (method: string, entries: readonly CodexHungRequestEntry<Owner>[]) => void
  }
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers = {}, spawnImpl) => {
    let frames = 0
    type InFlight = {
      method: string
      owner: Owner | undefined
      tracked: Promise<unknown>
      startedAt: number
      timedOut: boolean
      timerFired: boolean
      timer?: ReturnType<typeof setTimeout>
    }
    const inFlight = new Set<InFlight>()
    const clearAll = (): void => {
      for (const item of inFlight) {
        clearTimeout(item.timer)
      }
      inFlight.clear()
    }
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
      const tracked = trackedPromise ?? sent
      const entry: InFlight = {
        method,
        owner,
        tracked,
        startedAt: Date.now(),
        timedOut: false,
        timerFired: false
      }
      inFlight.add(entry)
      const timer = setTimeout(() => {
        entry.timerFired = true
        if (!inFlight.has(entry)) {
          return
        }
        if (frames === framesBefore && !connection.closed) {
          inFlight.delete(entry)
          if (watchOptions?.onHung) {
            const now = Date.now()
            const expired: InFlight[] = [entry]
            for (const item of inFlight) {
              if (now - item.startedAt >= CODEX_SHARED_SERVER_HUNG_MS) {
                inFlight.delete(item)
                clearTimeout(item.timer)
                expired.push(item)
              }
            }
            watchOptions.onHung(
              method,
              expired.map((item) => ({ owner: item.owner, request: item.tracked }))
            )
          } else {
            console.warn(
              `[codex-shared-server] pid ${connection.pid ?? '?'} answered nothing for ${CODEX_SHARED_SERVER_HUNG_MS} ms after ${method}; retiring it`
            )
            void connection.close()
          }
        } else if (entry.timedOut || connection.closed) {
          inFlight.delete(entry)
        }
      }, CODEX_SHARED_SERVER_HUNG_MS)
      entry.timer = timer
      timer.unref?.()
      // A reply settles the request; the transport's own timeout is no frame (it also calls onReply).
      sent.then(
        () => {
          frames += 1
          inFlight.delete(entry)
          clearTimeout(timer)
        },
        (error: unknown) => {
          if (error instanceof CodexAppServerTimeoutError) {
            entry.timedOut = true
            if (entry.timerFired) {
              inFlight.delete(entry)
            }
          } else {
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
