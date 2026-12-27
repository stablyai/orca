import { spawnProcess } from '@orca/process-host'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { logChildStderr } from '../mcp-servers/shared-process/child-stdio-mcp-transport'
import { prepareLinuxFdClosingLaunch } from '../daemon/launch/daemon-fd-closing-exec'
import { prepareMcpCommandLaunch } from '../mcp-servers/shared-process/shared-mcp-processes'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { MAX_SKILL_MD_BYTES, MCP_SKILLS_EXTENSION } from './mcp-skill-entries'
import { isAnswerTo, parsedMessage, sseAnswer } from './mcp-skills-sse'
import { asPlainRecord } from '#shared/validation/plain-record'

export const MCP_MODERN_PROTOCOL_VERSION = '2026-07-28'

export type McpSkillsServer =
  | {
      name: string
      transport: 'stdio'
      command: string
      args: readonly string[]
      env: Record<string, string>
      cwd: string
    }
  | { name: string; transport: 'http'; url: string; headers: Record<string, string> }

export type McpSkillsConnection = {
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
    message: string,
    readonly httpStatus: number | null = null
  ) {
    super(message)
    this.name = 'McpSkillsRequestError'
  }
}

export class McpSkillsUnauthorizedError extends Error {
  override name = 'McpSkillsUnauthorizedError'
  constructor() {
    super('The server asked for a sign-in')
  }
}

// JSON \u00XX escaping can expand up to 6x; cap above 6x SKILL.md plus envelope.
const MAX_RESPONSE_BYTES = 6 * MAX_SKILL_MD_BYTES + 1024 * 1024
const NAMED_METHODS = new Set(['resources/read', 'skills/get'])

const CLIENT_META = {
  'io.modelcontextprotocol/protocolVersion': MCP_MODERN_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'orca', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': { extensions: { [MCP_SKILLS_EXTENSION]: {} } }
}

function requestBody(id: number, method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: CLIENT_META } })
}

function settle(message: Record<string, unknown>, httpStatus: number | null = null): unknown {
  const error = asPlainRecord(message.error)
  if (error) {
    throw new McpSkillsRequestError(
      typeof error.code === 'number' ? error.code : null,
      typeof error.message === 'string'
        ? sliceAtCodeUnitLimit(error.message, 300)
        : 'request failed',
      httpStatus
    )
  }
  return message.result
}

async function openStdioSkillsConnection(
  server: Extract<McpSkillsServer, { transport: 'stdio' }>,
  signal?: AbortSignal
): Promise<McpSkillsConnection> {
  signal?.throwIfAborted()
  const launch = await waitForPromiseWithSignal(
    prepareLinuxFdClosingLaunch(() =>
      prepareMcpCommandLaunch({ ...server, args: [...server.args] }, server.cwd)
    ),
    signal
  )
  signal?.throwIfAborted()
  const child = spawnProcess({
    ...launch,
    stdio: 'pipe',
    // Own process group on POSIX so stopping it also terminates wrapper children like npx.
    detached: process.platform !== 'win32',
    timeoutMs: null
  })
  const posixGroup =
    process.platform === 'win32' ? null : createPosixGroupTermination(child, () => {})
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
  child.once('error', end)
  child.once('close', () => {
    void posixGroup?.stop()
    posixGroup?.close()
    end(new Error('The server’s process has ended.'))
  })
  child.stdin.on('error', () => {})
  let pieces: string[] = []
  let bufferedBytes = 0
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    bufferedBytes += Buffer.byteLength(chunk)
    if (bufferedBytes > MAX_RESPONSE_BYTES) {
      end(new Error('The server’s answer is too large.'))
      pieces = []
      bufferedBytes = 0
      return
    }
    const lines = chunk.split('\n')
    const unfinished = lines.pop()!
    if (lines.length === 0) {
      pieces.push(unfinished)
      return
    }
    lines[0] = pieces.join('') + lines[0]
    pieces = unfinished ? [unfinished] : []
    bufferedBytes = Buffer.byteLength(unfinished)
    for (const line of lines) {
      const message = parsedMessage(line)
      const id = message?.id
      if (message && typeof id === 'number' && isAnswerTo(message, id)) {
        waiting.get(id)?.resolve(message)
        waiting.delete(id)
      }
    }
  })
  let nextId = 1
  let closed = false
  return {
    request: (method, params, reqSignal) => {
      if (ended) {
        return Promise.reject(ended)
      }
      if (reqSignal.aborted) {
        return Promise.reject(abortSignalReason(reqSignal))
      }
      const id = nextId++
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const onAbort = (): void => {
          waiting.delete(id)
          reject(abortSignalReason(reqSignal))
        }
        reqSignal.addEventListener('abort', onAbort, { once: true })
        const done =
          <T>(fn: (v: T) => void) =>
          (v: T) => {
            reqSignal.removeEventListener('abort', onAbort)
            fn(v)
          }
        waiting.set(id, { resolve: done(resolve), reject: done(reject) })
        child.stdin.write(`${requestBody(id, method, params)}\n`)
      }).then(settle)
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
      // Headers matches names case-insensitively, so protocol values replace any-case config entries.
      const headers = new Headers(server.headers)
      headers.set('content-type', 'application/json')
      // Keep configured Accept types, as the MCP SDK does, and always offer JSON and SSE.
      const acceptTypes = (headers.get('accept') ?? '').split(',').map((type) => type.trim())
      acceptTypes.push('application/json', 'text/event-stream')
      headers.set('accept', [...new Set(acceptTypes.filter(Boolean))].join(', '))
      headers.set('mcp-protocol-version', MCP_MODERN_PROTOCOL_VERSION)
      headers.set('mcp-method', method)
      if (NAMED_METHODS.has(method) && typeof params.uri === 'string') {
        headers.set('mcp-name', mcpHeaderValue(params.uri))
      }
      const response = await fetchImpl(server.url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers,
        body: requestBody(id, method, params)
      })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        throw new McpSkillsUnauthorizedError()
      }
      const message = response.headers
        .get('content-type')
        ?.toLowerCase()
        .includes('text/event-stream')
        ? await sseAnswer(response, id, MAX_RESPONSE_BYTES)
        : parsedMessage(await boundedText(response))
      if (!message || !isAnswerTo(message, id)) {
        throw new McpSkillsRequestError(null, `HTTP ${response.status}`, response.status)
      }
      return settle(message, response.status)
    },
    close: () => {}
  }
}

export async function openMcpSkillsConnection(
  server: McpSkillsServer,
  signal?: AbortSignal
): Promise<McpSkillsConnection> {
  return server.transport === 'stdio'
    ? openStdioSkillsConnection(server, signal)
    : httpSkillsConnection(server)
}
