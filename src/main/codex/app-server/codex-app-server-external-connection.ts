import { createConnection, type Socket } from 'node:net'
import { PassThrough, type Duplex } from 'node:stream'
import WebSocket from 'ws'
import { isProviderRecord } from '../../provider-process/provider-json-record'
import { PROVIDER_RECORD_MAX_LINE_BYTES } from '../../provider-process/provider-record-reader'
import { createCodexAppServerRecordDispatcher } from './codex-app-server-record-dispatch'
import { CodexAppServerExitError } from './codex-app-server-exit-error'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from './codex-app-server-connection-types'

const SOCKET_HANDSHAKE_TIMEOUT_MS = 5_000
const SOCKET_CLOSE_TIMEOUT_MS = 1_000

/** Opens the client's socket; the caller initializes the Codex protocol. */
export async function openExternalCodexAppServerConnection(
  socketPath: string,
  handlers: CodexAppServerConnectionHandlers = {},
  createSocket?: (path: string) => Duplex
): Promise<CodexAppServerConnection> {
  if (process.platform === 'win32' && !createSocket) {
    throw new Error('Connecting to a Codex app-server Unix socket on Windows requires an adapter')
  }
  // Inject the Unix stream so ws does not parse or escape characters in the filesystem path.
  const options = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node HTTP accepts Duplex and ws guards socket-specific methods.
    createConnection: () => (createSocket?.(socketPath) ?? createConnection(socketPath)) as Socket,
    handshakeTimeout: SOCKET_HANDSHAKE_TIMEOUT_MS,
    closeTimeout: SOCKET_CLOSE_TIMEOUT_MS,
    maxPayload: PROVIDER_RECORD_MAX_LINE_BYTES,
    // The Codex daemon can reject upgrades that offer compression.
    perMessageDeflate: false
  }
  const socket = new WebSocket('ws://localhost/', options)
  // Pause between JSON-RPC messages even when ws decoded several from one socket read.
  const frames = new PassThrough({ objectMode: true })
  let opened = false
  let terminalError: Error | null = null

  function finish(error: Error): void {
    if (terminalError) {
      return
    }
    terminalError = error
    frames.destroy()
    dispatcher.failPending(error)
    if (opened) {
      handlers.onClose?.(error)
    }
  }

  function fail(error: Error): void {
    if (!terminalError) {
      socket.terminate()
      finish(error)
    }
  }

  function write(payload: Record<string, unknown>): void {
    socket.send(JSON.stringify(payload), (error) => {
      if (error) {
        fail(
          new CodexAppServerExitError('Could not write to the Codex app-server socket', false, {
            cause: error
          })
        )
      }
    })
  }

  function writeResponse(payload: Record<string, unknown>): void {
    if (!terminalError && socket.readyState === WebSocket.OPEN) {
      try {
        write(payload)
      } catch {
        // Fire-and-forget, as with the stdio transport.
      }
    }
  }

  const dispatcher = createCodexAppServerRecordDispatcher({
    handlers,
    writeResponse,
    onProtocolFailure: fail
  })

  socket.on('message', (data, isBinary) => {
    if (terminalError) {
      return
    }
    if (isBinary || !Buffer.isBuffer(data)) {
      fail(new CodexAppServerExitError('Codex app-server sent a non-text message', true))
      return
    }
    if (!frames.write(data)) {
      socket.pause()
    }
  })
  frames.on('drain', () => {
    if (!frames.isPaused()) {
      socket.resume()
    }
  })
  frames.on('data', (data: Buffer) => {
    const text = data.toString('utf8')
    let record: unknown
    try {
      record = JSON.parse(text)
    } catch {
      // Invalid JSON is handled with the other unclassifiable records.
    }
    try {
      if (isProviderRecord(record)) {
        dispatcher.dispatch(record)
      } else {
        handlers.onUnhandledFrame?.('frame:invalid-json', text)
      }
    } catch (error) {
      fail(
        new CodexAppServerExitError('Could not process a Codex app-server message', true, {
          cause: error
        })
      )
    }
  })

  const disconnected = new Promise<boolean>((resolve) => {
    socket.once('close', (code) => {
      resolve(true)
      finish(new CodexAppServerExitError(`Codex app-server socket disconnected (${code})`))
    })
  })
  socket.on('error', (error) => {
    fail(
      new CodexAppServerExitError(`Codex app-server socket failed: ${error.message}`, false, {
        cause: error
      })
    )
  })

  await new Promise<void>((resolve, reject) => {
    socket.once('close', () => reject(terminalError))
    socket.once('open', () => {
      opened = true
      resolve()
    })
  })

  return {
    pid: undefined,
    external: true,
    get closed() {
      return terminalError !== null || socket.readyState !== WebSocket.OPEN
    },
    request: (method, params, options = {}) => {
      if (terminalError || socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(
          terminalError ?? new Error(`codex app-server connection is closed (${method})`)
        )
      }
      return dispatcher.request(method, params, options, write)
    },
    notify: (method, params) =>
      writeResponse(params === undefined ? { method } : { method, params }),
    respond: (id, result) => writeResponse({ id, result }),
    respondWithError: (id, code, message) => writeResponse({ id, error: { code, message } }),
    pauseReading: () => {
      frames.pause()
      socket.pause()
    },
    resumeReading: () => {
      frames.resume()
      if (!frames.writableNeedDrain) {
        socket.resume()
      }
    },
    close: () => {
      if (!terminalError) {
        socket.resume()
        socket.close()
        finish(new Error('codex app-server connection closed'))
      }
      return disconnected
    }
  }
}
