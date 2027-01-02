// A minimal MCP client for reading an app's document and running its tool calls when the agent's
// own protocol carries neither. One connection per request: servers used this way are stateless.

import { spawnProcess } from '@orca/process-host'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { logChildStderr } from '../../mcp-servers/shared-process/child-stdio-mcp-transport'
import { prepareLinuxFdClosingLaunch } from '../../daemon/launch/daemon-fd-closing-exec'
import { prepareMcpCommandLaunch } from '../../mcp-servers/shared-process/shared-mcp-processes'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { asPlainRecord } from '#shared/validation/plain-record'
import { readMcpAppToolResult, type McpAppToolResult } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

const PROTOCOL = '2025-06-18'
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 30_000
const CALL_TIMEOUT_MS = 5 * 60_000

export type DirectMcpServer =
  | {
      name: string
      transport: 'stdio'
      command: string
      args: readonly string[]
      env: Record<string, string>
      cwd: string
    }
  | { name: string; transport: 'http'; url: string; headers: Record<string, string> }

export type DirectMcpConnection = {
  request: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>
  /** A JSON-RPC notification, which has no answer to wait for. */
  notify: (method: string, params: Record<string, unknown>) => Promise<void>
  close: () => void
}

class McpRequestError extends Error {
  constructor(message: string) {
    super(sliceAtCodeUnitLimit(message, 300) || 'MCP request failed')
    this.name = 'McpRequestError'
  }
}

const requestBody = (id: number, method: string, params: Record<string, unknown>): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params })

const notificationBody = (method: string, params: Record<string, unknown>): string =>
  JSON.stringify({ jsonrpc: '2.0', method, params })

function settle(message: Record<string, unknown>): unknown {
  const error = asPlainRecord(message.error)
  if (error) {
    throw new McpRequestError(typeof error.message === 'string' ? error.message : 'MCP request failed')
  }
  return message.result
}

async function boundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) {
    return ''
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new Error('The MCP server’s answer is too large.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function httpConnection(
  server: Extract<DirectMcpServer, { transport: 'http' }>
): DirectMcpConnection {
  let nextId = 1
  let sessionId: string | undefined
  const headersFor = (): Headers => {
    const headers = new Headers(server.headers)
    headers.set('content-type', 'application/json')
    headers.set('accept', 'application/json, text/event-stream')
    headers.set('mcp-protocol-version', PROTOCOL)
    if (sessionId) {
      headers.set('mcp-session-id', sessionId)
    }
    return headers
  }
  const keepSession = (response: Response): void => {
    sessionId = response.headers.get('mcp-session-id') ?? sessionId
  }
  return {
    request: async (method, params, timeoutMs = REQUEST_TIMEOUT_MS) => {
      const id = nextId++
      const headers = headersFor()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('MCP request timed out')), timeoutMs)
      try {
        const response = await fetch(server.url, {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers,
          body: requestBody(id, method, params)
        })
        keepSession(response)
        if (!response.ok) {
          await response.body?.cancel()
          throw new McpRequestError(`MCP HTTP ${response.status}`)
        }
        const text = await boundedText(response)
        const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
        if (contentType.includes('text/event-stream')) {
          // Minimal SSE: the JSON-RPC answer for this id is one `data:` line.
          for (const block of text.split(/\n\n+/)) {
            for (const line of block.split('\n')) {
              if (!line.startsWith('data:')) {
                continue
              }
              const message = asPlainRecord(JSON.parse(line.slice(5).trimStart()))
              if (message && message.id === id) {
                return settle(message)
              }
            }
          }
          throw new McpRequestError('MCP server sent no answer')
        }
        const message = asPlainRecord(JSON.parse(text))
        if (!message || message.id !== id) {
          throw new McpRequestError('Invalid MCP response')
        }
        return settle(message)
      } finally {
        clearTimeout(timer)
      }
    },
    notify: async (method, params) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('MCP request timed out')), REQUEST_TIMEOUT_MS)
      try {
        const response = await fetch(server.url, {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers: headersFor(),
          body: notificationBody(method, params)
        })
        keepSession(response)
        await response.body?.cancel()
        if (!response.ok) {
          throw new McpRequestError(`MCP HTTP ${response.status}`)
        }
      } finally {
        clearTimeout(timer)
      }
    },
    close: () => {}
  }
}

async function stdioConnection(
  server: Extract<DirectMcpServer, { transport: 'stdio' }>
): Promise<DirectMcpConnection> {
  const launch = await prepareLinuxFdClosingLaunch(() =>
    prepareMcpCommandLaunch({ ...server, args: [...server.args] }, server.cwd)
  )
  const child = spawnProcess({
    ...launch,
    stdio: 'pipe',
    detached: process.platform !== 'win32',
    timeoutMs: null
  })
  const posixGroup = process.platform === 'win32' ? null : createPosixGroupTermination(child, () => {})
  logChildStderr(`${server.name} (mcp-app)`, child)
  const waiting = new Map<
    number,
    { resolve: (message: Record<string, unknown>) => void; reject: (error: Error) => void }
  >()
  let ended: Error | null = null
  const end = (error: Error): void => {
    ended ??= error
    for (const pending of waiting.values()) {
      pending.reject(ended)
    }
    waiting.clear()
  }
  child.once('error', end)
  child.once('close', () => {
    void posixGroup?.stop()
    posixGroup?.close()
    end(new Error('The MCP server process ended.'))
  })
  child.stdin.on('error', () => {})
  let pieces: string[] = []
  let bufferedBytes = 0
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    bufferedBytes += Buffer.byteLength(chunk)
    if (bufferedBytes > MAX_RESPONSE_BYTES) {
      end(new Error('The MCP server answer is too large.'))
      pieces = []
      bufferedBytes = 0
      return
    }
    const lines = chunk.split('\n')
    const unfinished = lines.pop() ?? ''
    if (lines.length === 0) {
      pieces.push(unfinished)
      return
    }
    lines[0] = pieces.join('') + lines[0]
    pieces = unfinished ? [unfinished] : []
    bufferedBytes = Buffer.byteLength(unfinished)
    for (const line of lines) {
      if (!line.trim()) {
        continue
      }
      let message: Record<string, unknown> | null = null
      try {
        message = asPlainRecord(JSON.parse(line))
      } catch {
        continue
      }
      const id = message?.id
      if (message && typeof id === 'number' && waiting.has(id)) {
        waiting.get(id)?.resolve(message)
        waiting.delete(id)
      }
    }
  })
  let nextId = 1
  let closed = false
  return {
    request: (method, params, timeoutMs = REQUEST_TIMEOUT_MS) => {
      if (ended) {
        return Promise.reject(ended)
      }
      const id = nextId++
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new McpRequestError('MCP request timed out'))
        }, timeoutMs)
        const done =
          <T,>(fn: (value: T) => void) =>
          (value: T) => {
            clearTimeout(timer)
            fn(value)
          }
        waiting.set(id, {
          resolve: done((message) => resolve(settle(message))),
          reject: done(reject)
        })
        child.stdin.write(`${requestBody(id, method, params)}\n`)
      })
    },
    notify: async (method, params) => {
      if (ended) {
        throw ended
      }
      child.stdin.write(`${notificationBody(method, params)}\n`)
    },
    close: () => {
      if (closed) {
        return
      }
      closed = true
      end(new Error('closed'))
      child.stdin.end()
      if (posixGroup) {
        void posixGroup.stop()
      } else {
        void forceTerminateProcessTree(child)
      }
    }
  }
}

async function openDirectMcpConnection(server: DirectMcpServer): Promise<DirectMcpConnection> {
  const connection =
    server.transport === 'http' ? httpConnection(server) : await stdioConnection(server)
  try {
    await connection.request(
      'initialize',
      { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'orca', version: '1.0.0' } },
      REQUEST_TIMEOUT_MS
    )
    // Servers may refuse a listing until the client reports the initialized handshake complete.
    await connection.notify('notifications/initialized', {}).catch(() => {})
    return connection
  } catch (error) {
    connection.close()
    throw error
  }
}

export function withDirectMcpConnection<T>(
  server: DirectMcpServer,
  run: (connection: DirectMcpConnection) => Promise<T>
): Promise<T> {
  return openDirectMcpConnection(server).then(async (connection) => {
    try {
      return await run(connection)
    } finally {
      connection.close()
    }
  })
}

/** A server's tools as `tools/list` returns them; an unlistable server has none. */
export async function listMcpToolsDirect(
  server: DirectMcpServer
): Promise<Record<string, unknown>[]> {
  try {
    const result = await withDirectMcpConnection(server, (connection) =>
      connection.request('tools/list', {}, REQUEST_TIMEOUT_MS)
    )
    const record = asPlainRecord(result)
    const tools = record && Array.isArray(record.tools) ? record.tools : []
    return tools.filter((tool): tool is Record<string, unknown> => asPlainRecord(tool) !== null)
  } catch {
    return []
  }
}

export function readMcpResourceDirect(server: DirectMcpServer, uri: string): Promise<unknown> {
  return withDirectMcpConnection(server, (connection) =>
    connection.request('resources/read', { uri }, REQUEST_TIMEOUT_MS)
  )
}

export async function callMcpToolDirect(
  server: DirectMcpServer,
  name: string,
  args: Record<string, unknown>
): Promise<McpAppToolResult | null> {
  const result = await withDirectMcpConnection(server, (connection) =>
    connection.request('tools/call', { name, arguments: args }, CALL_TIMEOUT_MS)
  )
  return readMcpAppToolResult(result)
}
