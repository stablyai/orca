import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { OrcaAdapterError, type OrcaRpcRequest, type OrcaRpcTransport } from './types'

export type LocalSocketTransportOptions = {
  readonly userDataPathForProfile: (profileId: string) => string
  readonly expectedEndpointForProfile?: (profileId: string) => string
  readonly timeoutMs?: number
}

type OrcadRuntimeMetadata = {
  readonly authToken?: string
  readonly transports?: readonly { readonly kind?: string; readonly endpoint?: string }[]
}

/**
 * Local NDJSON Unix socket transport that discovers the running orcad daemon from
 * <userDataPath>/orca-runtime.json per call (surviving daemon restarts).
 */
export function createLocalSocketOrcaTransport(
  options: LocalSocketTransportOptions
): OrcaRpcTransport {
  const timeoutMs = options.timeoutMs ?? 15_000

  return {
    call<TResult = unknown>(request: OrcaRpcRequest): Promise<TResult> {
      const userDataPath = options.userDataPathForProfile(request.profileId)
      const metadataPath = path.join(userDataPath, 'orca-runtime.json')
      let metadata: OrcadRuntimeMetadata
      try {
        metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as OrcadRuntimeMetadata
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return Promise.reject(
          new OrcaAdapterError(
            'TRANSPORT_ERROR',
            `Cannot read orcad runtime metadata at ${metadataPath}: ${msg}`
          )
        )
      }

      const expectedEndpoint = options.expectedEndpointForProfile?.(request.profileId)
      const wsTransport = metadata.transports?.find((t) => t.kind === 'websocket')
      if (expectedEndpoint && wsTransport?.endpoint && wsTransport.endpoint !== expectedEndpoint) {
        return Promise.reject(
          new OrcaAdapterError(
            'TRANSPORT_ERROR',
            `orcad profile "${request.profileId}" endpoint mismatch: expected ${expectedEndpoint}, got ${wsTransport.endpoint}`
          )
        )
      }

      const unixTransport = metadata.transports?.find(
        // Windows publishes a named pipe, which net.createConnection opens the same way.
        (t) => (t.kind === 'unix' || t.kind === 'named-pipe') && typeof t.endpoint === 'string'
      )
      if (!unixTransport?.endpoint || !metadata.authToken) {
        return Promise.reject(
          new OrcaAdapterError(
            'TRANSPORT_ERROR',
            `orcad runtime metadata for "${request.profileId}" is missing a local unix socket or authToken.`
          )
        )
      }

      const socketPath = unixTransport.endpoint
      if (process.platform !== 'win32') {
        const stats = fs.lstatSync(socketPath, { throwIfNoEntry: false })
        if (
          !stats ||
          (stats.mode & 0o077) !== 0 ||
          (process.getuid && stats.uid !== process.getuid())
        ) {
          return Promise.reject(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad socket at ${socketPath} is missing or not private to the current user.`
            )
          )
        }
      }

      const id = randomUUID()
      const { authToken } = metadata

      return new Promise<TResult>((resolve, reject) => {
        const socket = net.createConnection(socketPath)
        socket.setEncoding('utf8')
        let buffer = ''
        let settled = false

        const finish = (err: Error | null, value?: TResult) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          socket.destroy()
          if (err) {
            reject(err)
          } else {
            resolve(value as TResult)
          }
        }

        const timer = setTimeout(() => {
          finish(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad local RPC "${request.method}" on profile "${request.profileId}" timed out after ${timeoutMs}ms.`
            )
          )
        }, timeoutMs)

        socket.on('connect', () => {
          const payload = JSON.stringify({
            id,
            method: request.method,
            params: request.params,
            authToken
          })
          socket.write(`${payload}\n`)
        })

        socket.on('data', (chunk: string) => {
          buffer += chunk
          let idx = buffer.indexOf('\n')
          while (idx !== -1 && !settled) {
            const line = buffer.slice(0, idx).trim()
            buffer = buffer.slice(idx + 1)
            idx = buffer.indexOf('\n')
            if (!line) {
              continue
            }
            try {
              const parsed = JSON.parse(line) as {
                type?: string
                id?: string
                ok?: boolean
                result?: TResult
                error?: { message?: string }
              }
              if (parsed.type === 'keepalive') {
                timer.refresh()
                continue
              }
              if (parsed.id !== id) {
                continue
              }
              if (parsed.ok === false || parsed.error) {
                finish(
                  new OrcaAdapterError(
                    'TRANSPORT_ERROR',
                    parsed.error?.message ?? `orcad RPC "${request.method}" failed.`
                  )
                )
                return
              }
              finish(null, parsed.result)
              return
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error)
              finish(
                new OrcaAdapterError(
                  'TRANSPORT_ERROR',
                  `Invalid NDJSON response from orcad: ${msg}`
                )
              )
              return
            }
          }
        })

        socket.on('error', (error) => {
          finish(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad local socket error on "${request.profileId}": ${error.message}`
            )
          )
        })

        socket.on('close', () => {
          finish(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad closed local socket before responding to "${request.method}" on "${request.profileId}".`
            )
          )
        })
      })
    }
  }
}
