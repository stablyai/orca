// A short-lived MCP 2026-07-28 client for the skills extension: one request at a time to a server the
// agent already reaches, over its own stdio child or its HTTP endpoint. The protocol carries its
// version and capabilities on every request, so no handshake or session outlives a listing or read.
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { logChildStderr } from '../mcp-servers/shared-process/child-stdio-mcp-transport'
import { record } from './mcp-skill-entries'
import { prepareMcpCommandLaunch } from '../mcp-servers/shared-process/shared-mcp-processes'

export const MCP_MODERN_PROTOCOL_VERSION = '2026-07-28'

/** A server as the agent's MCP configuration has it. */
export type McpSkillsServer =
  | {
      name: string
      transport: 'stdio'
      command: string
      args: readonly string[]
      env: Record<string, string>
      /** The agent's folder, where it runs its own copy. */
      cwd: string
    }
  | { name: string; transport: 'http'; url: string; headers: Record<string, string> }

export type McpSkillsConnection = {
  /** The request's `result`; a JSON-RPC error rejects with McpSkillsRequestError. */
  request: (
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<unknown>
  close: () => void
}

export class McpSkillsRequestError extends Error {
  constructor(
    readonly code: number | null,
    message: string
  ) {
    super(message)
    this.name = 'McpSkillsRequestError'
  }
}

/** The server wants credentials Orca doesn't hold (the agent signed in itself). */
export class McpSkillsUnauthorizedError extends Error {
  constructor() {
    super('The server asked for a sign-in')
    this.name = 'McpSkillsUnauthorizedError'
  }
}

const MAX_RESPONSE_BYTES = 24 * 1024 * 1024
const STOP_GRACE_MS = 2_000

function requestMeta(): Record<string, unknown> {
  return {
    'io.modelcontextprotocol/protocolVersion': MCP_MODERN_PROTOCOL_VERSION,
    'io.modelcontextprotocol/clientInfo': { name: 'orca', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {}
  }
}

function requestBody(id: number, method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: requestMeta() } })
}

function settle(message: Record<string, unknown>): unknown {
  const error = record(message.error)
  if (error) {
    throw new McpSkillsRequestError(
      typeof error.code === 'number' ? error.code : null,
      typeof error.message === 'string' ? error.message.slice(0, 300) : 'request failed'
    )
  }
  return message.result
}

function parsedMessage(text: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(text))
  } catch {
    return null
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('aborted')
}

export async function openStdioSkillsConnection(
  server: Extract<McpSkillsServer, { transport: 'stdio' }>,
  spawn: PipedProcessSpawner = spawnProcess
): Promise<McpSkillsConnection> {
  const launch = await prepareMcpCommandLaunch({ ...server, args: [...server.args] }, server.cwd)
  const child = spawn({
    program: launch.program,
    args: launch.args,
    cwd: launch.cwd,
    env: launch.env,
    stdio: 'pipe',
    // Its own process group on POSIX, so closing it takes `npx`'s children too.
    detached: process.platform !== 'win32',
    timeoutMs: null
  })
  logChildStderr(`${server.name} (skills)`, child)
  const waiting = new Map<
    number,
    { resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void }
  >()
  let ended: Error | null = null
  const end = (error: Error): void => {
    ended ??= error
    for (const pending of waiting.values()) {
      pending.reject(ended)
    }
    waiting.clear()
  }
  child.once('error', (error) => end(error))
  child.once('close', () => end(new Error('The server’s process has ended.')))
  child.stdin.on('error', () => {})
  let buffered = ''
  let bufferedBytes = 0
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffered += chunk
    bufferedBytes += Buffer.byteLength(chunk)
    if (bufferedBytes > MAX_RESPONSE_BYTES) {
      end(new Error('The server’s answer is too large.'))
      buffered = ''
      bufferedBytes = 0
      return
    }
    let newline = buffered.indexOf('\n')
    while (newline !== -1) {
      // A line that isn't JSON-RPC (a server logging to stdout) is skipped, as agents skip it.
      const message = parsedMessage(buffered.slice(0, newline))
      bufferedBytes -= Buffer.byteLength(buffered.slice(0, newline + 1))
      buffered = buffered.slice(newline + 1)
      const id = message?.id
      if (message && typeof id === 'number' && ('result' in message || 'error' in message)) {
        waiting.get(id)?.resolve(message)
        waiting.delete(id)
      }
      newline = buffered.indexOf('\n')
    }
  })
  let nextId = 1
  let closed = false
  return {
    request: (method, params, signal) => {
      if (ended) {
        return Promise.reject(ended)
      }
      if (signal.aborted) {
        return Promise.reject(abortError(signal))
      }
      const id = nextId++
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const onAbort = (): void => {
          waiting.delete(id)
          reject(abortError(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        waiting.set(id, {
          resolve: (message) => {
            signal.removeEventListener('abort', onAbort)
            resolve(message)
          },
          reject: (error) => {
            signal.removeEventListener('abort', onAbort)
            reject(error)
          }
        })
        child.stdin.write(`${requestBody(id, method, params)}\n`)
      }).then(settle)
    },
    close: () => {
      if (closed) {
        return
      }
      closed = true
      end(new Error('closed'))
      // Ending stdin is most stdio servers' cue to exit; the tree is signalled for the rest.
      child.stdin.end()
      void signalProcessTree(child, 'SIGTERM')
      setTimeout(() => void forceTerminateProcessTree(child), STOP_GRACE_MS).unref()
    }
  }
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
      throw new Error('The server’s answer is too large.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The answer to request `id` in an SSE stream; stops reading at the first event that carries it. */
async function sseAnswer(response: Response, id: number): Promise<Record<string, unknown> | null> {
  const reader = response.body?.getReader()
  if (!reader) {
    return null
  }
  const decoder = new TextDecoder()
  let size = 0
  let pending = ''
  for (;;) {
    const { done, value } = await reader.read()
    pending += done ? decoder.decode() : decoder.decode(value, { stream: true })
    if (!done) {
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('The server’s answer is too large.')
      }
    }
    // A trailing CR may be the first half of a CRLF split across chunks.
    const held = !done && pending.endsWith('\r') ? '\r' : ''
    const events = pending
      .slice(0, pending.length - held.length)
      .replace(/\r\n?/g, '\n')
      .split('\n\n')
    pending = (done ? '' : events.pop()!) + held
    for (const event of events) {
      const message = sseResponseFor(id, event)
      if (message) {
        await reader.cancel()
        return message
      }
    }
    if (done) {
      return null
    }
  }
}

/** The response to request `id` in an SSE body: the first event carrying it with a result or error. */
export function sseResponseFor(id: number, body: string): Record<string, unknown> | null {
  for (const event of body.replace(/\r\n?/g, '\n').split('\n\n')) {
    const data = event
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n')
    const message = data ? parsedMessage(data) : null
    if (message?.id === id && ('result' in message || 'error' in message)) {
      return message
    }
  }
  return null
}

const NAMED_METHODS = new Set(['resources/read', 'skills/get'])

/** Header values outside printable ASCII travel base64-encoded, as the transport spells it. */
function mcpHeaderValue(value: string): string {
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : `=?base64?${Buffer.from(value).toString('base64')}?=`
}

export function httpSkillsConnection(
  server: Extract<McpSkillsServer, { transport: 'http' }>,
  fetchImpl: typeof fetch = fetch
): McpSkillsConnection {
  let nextId = 1
  return {
    request: async (method, params, signal) => {
      const id = nextId++
      const response = await fetchImpl(server.url, {
        method: 'POST',
        signal,
        headers: {
          ...server.headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': MCP_MODERN_PROTOCOL_VERSION,
          'mcp-method': method,
          ...(NAMED_METHODS.has(method) && typeof params.uri === 'string'
            ? { 'mcp-name': mcpHeaderValue(params.uri) }
            : {})
        },
        body: requestBody(id, method, params)
      })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        throw new McpSkillsUnauthorizedError()
      }
      const message = response.headers.get('content-type')?.includes('text/event-stream')
        ? await sseAnswer(response, id)
        : parsedMessage(await boundedText(response))
      if (!message) {
        throw new McpSkillsRequestError(null, `HTTP ${response.status}`)
      }
      return settle(message)
    },
    close: () => {}
  }
}

export async function openMcpSkillsConnection(
  server: McpSkillsServer
): Promise<McpSkillsConnection> {
  return server.transport === 'stdio'
    ? openStdioSkillsConnection(server)
    : httpSkillsConnection(server)
}
