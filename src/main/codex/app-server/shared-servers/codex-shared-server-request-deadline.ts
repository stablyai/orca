import {
  DEFAULT_CODEX_REQUEST_TIMEOUT_MS,
  type spawnCodexAppServerConnection
} from '../codex-app-server-connection'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'

const THREAD_OPEN_METHODS = new Set(['thread/start', 'thread/resume', 'thread/fork'])

export function opensCodexSharedThread(method: string): boolean {
  return THREAD_OPEN_METHODS.has(method)
}

export function codexSharedRequestTimeoutMs(timeoutMs: number | null | undefined): number {
  return Math.min(
    timeoutMs === undefined ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS : (timeoutMs ?? Infinity),
    120_000
  )
}

export function withCodexSharedRequestDeadlines(
  connect: typeof spawnCodexAppServerConnection,
  onTimeout: (method: string, timeoutMs: number) => void
): typeof spawnCodexAppServerConnection {
  return async (...args) => {
    const connection = await connect(...args)
    const send = connection.request.bind(connection)
    connection.request = (method, params, options) => {
      // The lease times thread opens so it retains ownership of late replies.
      if (opensCodexSharedThread(method) && options?.timeoutMs === null) {
        return send(method, params, options)
      }
      const timeoutMs = codexSharedRequestTimeoutMs(options?.timeoutMs)
      return send(method, params, { ...options, timeoutMs }).catch((error: unknown) => {
        if (error instanceof CodexAppServerTimeoutError) {
          onTimeout(method, timeoutMs)
        }
        throw error
      })
    }
    return connection
  }
}
