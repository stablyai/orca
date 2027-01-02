import { awakeNow } from '../../../power/awake-clock'
import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import type { CodexAppServerConnectionHandlers } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { reportCodexSharedServerProblem } from '../codex-server-launch-telemetry'
import type { CodexSharedServer } from './codex-shared-server'
import { codexSharedServerProblemFacts } from './codex-shared-server-problem-facts'

/** A request with no answer, and no other frame from the server, for this long means it hung. */
export const CODEX_SHARED_SERVER_HUNG_MS = 120_000
const READING_RECHECK_MS = 5_000

export function armReadingDeadline(
  ms: number,
  pausedMs: () => number,
  onExpired: (readerPaused: boolean) => void,
  keepWaiting?: () => boolean
): () => void {
  const startedAt = awakeNow()
  const pausedAtStart = pausedMs()
  let timer = setTimeout(check, ms)
  timer.unref?.()

  function check(): void {
    if (keepWaiting?.() === false) {
      return
    }
    const pausedDuration = pausedMs() - pausedAtStart
    const readingMs = awakeNow() - startedAt - pausedDuration
    if (readingMs >= ms) {
      onExpired(pausedDuration > 0)
    } else {
      timer = setTimeout(check, Math.max(READING_RECHECK_MS, ms - readingMs))
      timer.unref?.()
    }
  }

  return () => clearTimeout(timer)
}

/** Opens a shared server that retires itself once it stops answering: a request stays
 *  outstanding while no frame arrives. Its chats end as an unexpected exit and each reconnects
 *  to a fresh server on its next message. */
export function retiringHungCodexServers(
  connect: typeof spawnCodexAppServerConnection,
  server: CodexSharedServer
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers = {}, spawnImpl) => {
    let frames = 0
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
        onUnhandledFrame: heard(handlers.onUnhandledFrame)
      } satisfies CodexAppServerConnectionHandlers,
      spawnImpl
    )
    const send = connection.request.bind(connection)
    connection.request = (method, params, options = {}) => {
      const framesBefore = frames
      const cancel = armReadingDeadline(
        CODEX_SHARED_SERVER_HUNG_MS,
        server.pausedMs,
        (readerPaused) => {
          console.warn(
            `[codex-shared-server] pid ${connection.pid ?? '?'} answered nothing for ${CODEX_SHARED_SERVER_HUNG_MS} ms after ${method}; retiring it`
          )
          reportCodexSharedServerProblem(
            'hang_retired',
            codexSharedServerProblemFacts(server, 'request_silent', { readerPaused })
          )
          void connection.close()
        },
        () => frames === framesBefore && !connection.closed
      )
      const sent = send(method, params, options)
      // A reply settles the request; the transport's own timeout is no frame (it also calls onReply).
      sent.then(
        () => {
          frames += 1
          cancel()
        },
        (error: unknown) => {
          if (!(error instanceof CodexAppServerTimeoutError)) {
            frames += 1
            cancel()
          }
        }
      )
      return sent
    }
    return connection
  }
}
