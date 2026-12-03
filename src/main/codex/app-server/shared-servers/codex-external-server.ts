import { createConnection } from 'node:net'
import { isAbsolute } from 'node:path'
import WebSocket from 'ws'
import { isProviderRecord } from '../../../provider-process/provider-json-record'
import { PROVIDER_RECORD_MAX_LINE_BYTES } from '../../../provider-process/provider-record-reader'
import { createCodexAppServerRecordDispatcher } from '../codex-app-server-record-dispatch'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'

export function configuredCodexServerSocket(): string | null {
  const path = process.env.ORCA_CODEX_APP_SERVER_SOCKET?.replace(/^unix:\/\//, '')
  return process.platform !== 'win32' && path && isAbsolute(path) ? path : null
}

/** The pool owns this transport. Closing it leaves the independently started server running. */
export async function connectExternalCodexServer(
  path: string,
  handlers: CodexAppServerConnectionHandlers
): Promise<CodexAppServerConnection> {
  const socket = new WebSocket('ws://localhost/', {
    createConnection: () => createConnection(path),
    perMessageDeflate: false,
    handshakeTimeout: 5000,
    maxPayload: PROVIDER_RECORD_MAX_LINE_BYTES
  })
  let nextRequestId = 1
  let closing = false
  const write = (record: Record<string, unknown>) => {
    socket.send(JSON.stringify(record), (error) => {
      if (error) {
        socket.terminate()
      }
    })
  }
  const dispatcher = createCodexAppServerRecordDispatcher({
    handlers,
    writeResponse: write,
    onProtocolFailure: () => socket.terminate()
  })
  const disconnected = new Promise<boolean>((resolve) => {
    socket.once('close', () => {
      const error = new Error('The external Codex app-server connection closed.')
      dispatcher.failPending(error)
      handlers.onClose?.(error)
      handlers.onExit?.(error, { expected: closing })
      resolve(true)
    })
  })
  socket.on('error', () => socket.terminate())
  socket.on('message', (data, binary) => {
    try {
      const record: unknown =
        !binary && Buffer.isBuffer(data) ? JSON.parse(data.toString('utf8')) : null
      if (isProviderRecord(record)) {
        dispatcher.dispatch(record)
      } else {
        socket.terminate()
      }
    } catch {
      socket.terminate()
    }
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
    socket.once('close', () =>
      reject(new Error('Could not connect to the external Codex app-server.'))
    )
  })
  return {
    pid: undefined,
    externalSocket: path,
    get closed() {
      return socket.readyState !== WebSocket.OPEN
    },
    request(method, params, options = {}) {
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error('Codex is disconnected.'))
      }
      const id = nextRequestId++
      const timeout = options.timeoutMs === undefined ? 30_000 : options.timeoutMs
      return new Promise((resolve, reject) => {
        const timer =
          timeout === null
            ? undefined
            : setTimeout(() => {
                dispatcher.timeOutPending(id)
                reject(new Error(`Timed out waiting for Codex ${method}.`))
              }, timeout)
        dispatcher.addPending(id, { method, resolve, reject, timer, onReply: options.onReply })
        try {
          write({ method, id, params })
        } catch (error) {
          clearTimeout(timer)
          dispatcher.deletePending(id)
          reject(error)
        }
      })
    },
    notify: (method, params) => write({ method, params }),
    respond: (id, result) => write({ id, result }),
    respondWithError: (id, code, message) => write({ id, error: { code, message } }),
    pauseReading: () => socket.pause(),
    resumeReading: () => socket.resume(),
    close() {
      closing = true
      socket.close()
      return disconnected
    }
  }
}
