import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import { codexFrameThreadId } from './codex-shared-server-frames'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'

const THREAD_OPENS = new Set(['thread/start', 'thread/resume', 'thread/fork'])

type RequestWatch = {
  threadId: string | null
  heard: boolean
  id?: number
  clear: () => void
}

export function retiringUnansweredCodexServers(
  connect: typeof spawnCodexAppServerConnection
): typeof spawnCodexAppServerConnection {
  return async (launch, handlers = {}, spawnImpl) => {
    const turns = new Set<RequestWatch>()
    const hear = (params: unknown): void => {
      if (turns.size === 0) {
        return
      }
      const threadId = codexFrameThreadId(params)
      if (threadId !== null) {
        for (const watch of turns) {
          if (watch.threadId === threadId) {
            watch.heard = true
          }
        }
      }
    }
    const connection = await connect(
      launch,
      {
        ...handlers,
        onNotification: (method, params) => {
          hear(params)
          handlers.onNotification?.(method, params)
        },
        onServerRequest: (request) => {
          hear(request.params)
          handlers.onServerRequest?.(request)
        },
        onLateReply: (id) => {
          for (const watch of turns) {
            if (watch.id === id) {
              watch.clear()
              break
            }
          }
          handlers.onLateReply?.(id)
        }
      },
      spawnImpl
    )
    const send = connection.request.bind(connection)
    connection.request = (method, params, options = {}) => {
      const threadId =
        method === 'turn/start' && typeof params?.threadId === 'string' ? params.threadId : null
      if (threadId === null && !THREAD_OPENS.has(method)) {
        return send(method, params, options)
      }
      const watch: RequestWatch = {
        threadId,
        heard: false,
        clear: () => {
          clearTimeout(timer)
          turns.delete(watch)
        }
      }
      const timer = setTimeout(() => {
        turns.delete(watch)
        if (!connection.closed && !watch.heard) {
          console.warn(
            `[codex-shared-server] pid ${connection.pid ?? '?'} left ${method} unanswered for ${CODEX_SHARED_SERVER_HUNG_MS} ms; retiring it`
          )
          void connection.close()
        }
      }, CODEX_SHARED_SERVER_HUNG_MS)
      timer.unref?.()
      if (threadId !== null) {
        turns.add(watch)
      }
      const sent = send(
        method,
        params,
        threadId === null
          ? options
          : {
              ...options,
              onRequestId: (id) => {
                watch.id = id
                options.onRequestId?.(id)
              }
            }
      )
      sent.then(watch.clear, (error: unknown) => {
        if (!(error instanceof CodexAppServerTimeoutError)) {
          watch.clear()
        }
      })
      return sent
    }
    return connection
  }
}
