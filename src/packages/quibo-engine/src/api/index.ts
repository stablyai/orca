import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  EngineError,
  NotImplementedError,
  type Actor,
  type ApiServer,
  type EngineContext,
  type EngineErrorCode,
  type Machine
} from '../contracts'
import { recordConnected } from '../machines/last-connected'
import { requireBindAddress } from './bind-address'
import { lastSequence, streamChanges } from './change-stream'
import { runningEngineBuild } from './engine-build'
import { callOperation } from './operations'
import {
  BROKER_PATH,
  CONNECT_PATH,
  EVENTS_PATH,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_PATH
} from './protocol'

export * from './protocol'

const MAX_BODY_BYTES = 1024 * 1024
const DRAIN_MS = 5_000

const STATUS: Record<EngineErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  'not-found': 404,
  'stale-version': 409,
  'claim-lost': 409,
  invalid: 400,
  'update-required': 426,
  offline: 503
}

function describe(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof EngineError) {
    return { status: STATUS[error.code], code: error.code, message: error.message }
  }
  if (error instanceof NotImplementedError) {
    return { status: 501, code: 'invalid', message: error.message }
  }
  // Postgres refuses a value that is not of the column's type, such as a text version number.
  if (error instanceof Error && 'code' in error && error.code === '22P02') {
    return { status: 400, code: 'invalid', message: 'An argument has the wrong type' }
  }
  // Details of unexpected failures stay in the engine's log.
  console.error('Engine API request failed', error)
  return { status: 500, code: 'invalid', message: 'The engine failed to handle the request' }
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store'
  })
  response.end(text)
}

/** The client hung up before its request was read. */
class ClientGone extends Error {}

async function readBody(request: IncomingMessage): Promise<object> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of request) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        throw new EngineError('invalid', 'The request is too large')
      }
      chunks.push(chunk)
    }
  } catch (error) {
    throw error instanceof EngineError ? error : new ClientGone()
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (body && typeof body === 'object') {
      return body
    }
  } catch {
    // Reported below.
  }
  throw new EngineError('invalid', 'The request body must be a JSON object')
}

export function createApiServer(context: EngineContext): ApiServer {
  const bearer = (request: IncomingMessage): string | undefined =>
    /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]

  let running: { close: () => Promise<void> } | null = null
  let refused: EngineError | undefined
  /** The machine behind each open event stream. */
  const following = new Map<WebSocket, string>()

  /** Still being written, so closing can wait for them. */
  const recording = new Set<Promise<void>>()

  function noteConnected(machineId: string): void {
    const write = recordConnected(context, machineId)
      .catch((error: unknown) => console.error('Could not record a connected computer', error))
      .finally(() => recording.delete(write))
    recording.add(write)
  }

  function markConnected(machines: unknown): unknown {
    const connected = new Set(following.values())
    return Array.isArray(machines)
      ? machines.map((machine: Machine) =>
          connected.has(machine.id)
            ? { ...machine, connected: true, lastConnectedAt: context.clock.now().toISOString() }
            : { ...machine, connected: false }
        )
      : machines
  }

  /** Token first, then version: a stranger learns nothing, an old client changes nothing. */
  async function admit(request: IncomingMessage): Promise<{ actor: Actor; token: string }> {
    const token = bearer(request)
    const actor = token ? await context.authenticator.authenticate(token) : null
    if (!token || !actor) {
      throw new EngineError('unauthorized', 'A valid token is required')
    }
    if (request.headers[PROTOCOL_HEADER] !== String(PROTOCOL_VERSION)) {
      throw new EngineError('update-required', 'This app and the engine differ: update Quibo')
    }
    if (refused) {
      throw refused
    }
    return { actor, token }
  }

  return {
    async listen(refusal) {
      const { host, port } = context.config
      requireBindAddress(host)
      if (running) {
        throw new EngineError('invalid', 'The API is already listening')
      }
      refused = refusal
      const schema = await context.db.schemaVersion()
      // Another, newer engine may migrate the shared database while this one runs.
      const requireSameSchema = async (): Promise<void> => {
        if ((await context.db.schemaVersion()) !== schema) {
          throw new EngineError('update-required', 'The database was upgraded: update Quibo')
        }
      }

      const handle = async (request: IncomingMessage): Promise<unknown> => {
        if (request.method === 'POST' && request.url === BROKER_PATH && !refused) {
          return context.broker.answerAgent(bearer(request) ?? '', await readBody(request))
        }
        const { actor } = await admit(request)
        if (request.method === 'GET' && request.url === CONNECT_PATH) {
          await requireSameSchema()
          return {
            protocol: PROTOCOL_VERSION,
            schemaVersion: schema,
            actor,
            engine: context.config.build ?? runningEngineBuild()
          }
        }
        if (request.method === 'POST' && request.url === RPC_PATH) {
          const { method, args }: { method?: unknown; args?: unknown } = await readBody(request)
          await requireSameSchema()
          const result = await callOperation(context, actor, method, args)
          return { result: method === 'machines.list' ? markConnected(result) : result }
        }
        throw new EngineError('not-found', 'No such path')
      }

      const server = createServer((request, response) => {
        handle(request).then(
          (body) => reply(response, 200, body),
          (error) => {
            // Nobody to answer, and nothing failed. Node drops a request that arrived whole too.
            if (error instanceof ClientGone || (request.destroyed && !request.complete)) {
              return
            }
            const { status, code, message } = describe(error)
            reply(response, status, { error: { code, message } })
          }
        )
      })

      const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })
      const upgrade = async (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer
      ): Promise<void> => {
        const { actor, token } = await admit(request)
        const url = new URL(request.url ?? '/', 'http://engine')
        if (url.pathname !== EVENTS_PATH) {
          throw new EngineError('not-found', 'No such path')
        }
        await requireSameSchema()
        const asked = url.searchParams.get('since')
        const since = asked === null ? await lastSequence(context) : Number(asked)
        // Number('') is 0, which would replay the whole history.
        if (asked === '' || !Number.isSafeInteger(since) || since < 0) {
          throw new EngineError('invalid', 'since must be a sequence number')
        }
        sockets.handleUpgrade(request, socket, head, (client) => {
          const { machineId } = actor
          if (machineId) {
            following.set(client, machineId)
            noteConnected(machineId)
            client.on('close', () => {
              if (following.delete(client)) {
                noteConnected(machineId)
              }
            })
          }
          streamChanges(context, client, token, actor, since)
        })
      }
      server.on('upgrade', (request, socket, head) => {
        socket.on('error', () => socket.destroy())
        upgrade(request, socket, head).catch((error) => {
          const { status } = describe(error)
          socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
        })
      })

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve()
        })
      })
      running = {
        close: () =>
          new Promise<void>((resolve) => {
            new Set(following.values()).forEach(noteConnected)
            following.clear()
            for (const client of sockets.clients) {
              client.terminate()
            }
            const force = setTimeout(() => server.closeAllConnections(), DRAIN_MS)
            server.close(() => {
              clearTimeout(force)
              resolve()
            })
            server.closeIdleConnections()
          })
      }
      const address = server.address()
      const bound = typeof address === 'object' && address ? address.port : port
      return { url: `http://${host.includes(':') ? `[${host}]` : host}:${bound}` }
    },
    async close() {
      const current = running
      running = null
      await current?.close()
      await Promise.all(recording)
    }
  }
}
