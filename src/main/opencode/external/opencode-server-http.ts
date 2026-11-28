import { isIP } from 'node:net'
import { z } from 'zod'
import { isOpenCodeExternalServerUrl } from '../../../shared/agent-launch/choices/external-agent-server-settings'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { SearchSubprocessLineAccumulator } from '../../../shared/process-streams/search-subprocess-lines'
import { AcpAgentError, AcpAuthRequiredError } from '../../acp/transport/acp-errors'

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export function openCodeExternalServerUrl(agent: string, url?: string | null): string | null {
  return (agent === 'opencode' || agent === 'opencode2') && isOpenCodeExternalServerUrl(url)
    ? url
    : null
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || (isIP(host) === 4 && host.startsWith('127.'))
}

async function readPassword(env: NodeJS.ProcessEnv, base: URL): Promise<string | undefined> {
  if (env.ORCA_OPENCODE_PASSWORD) {
    return env.ORCA_OPENCODE_PASSWORD
  }
  if (env.ORCA_OPENCODE_PASSWORD_FILE) {
    const allowedUrl = env.ORCA_OPENCODE_PASSWORD_FILE_URL
    if (
      allowedUrl &&
      (!isOpenCodeExternalServerUrl(allowedUrl) || new URL(allowedUrl).origin !== base.origin)
    ) {
      return undefined
    }
    try {
      const { buffer } = await readNodeFileWithinLimit(env.ORCA_OPENCODE_PASSWORD_FILE, 4096, {
        regularFileOnly: true,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      return buffer.toString('utf8').trim()
    } catch {
      throw new Error('The OpenCode server password file could not be read')
    }
  }
  return env.OPENCODE_PASSWORD
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) {
    return undefined
  }
  const buffers: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        throw new Error('OpenCode server response exceeded its size limit')
      }
      buffers.push(value)
    }
    return size === 0 ? undefined : JSON.parse(Buffer.concat(buffers, size).toString('utf8'))
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export class OpenCodeServerHttp {
  private readonly base: URL
  private authorization?: Promise<string | undefined>

  constructor(
    url: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly signal: AbortSignal
  ) {
    if (!isOpenCodeExternalServerUrl(url)) {
      throw new Error('The OpenCode server URL is invalid')
    }
    this.base = new URL(url)
    if (!this.base.pathname.endsWith('/')) {
      this.base.pathname += '/'
    }
  }

  async info(): Promise<{ version: string; pid: number }> {
    const info = z
      .object({ version: z.string(), pid: z.number().int().positive() })
      .parse(await this.json('GET', '/api/info'))
    if (!info.version.startsWith('2.')) {
      throw new Error('The external OpenCode server requires the OpenCode 2 API')
    }
    return info
  }

  async json(method: string, path: string, body?: unknown): Promise<unknown> {
    const raw = await this.raw(method, path, body)
    return raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw
  }

  async raw(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.fetch(method, path, body, AbortSignal.timeout(REQUEST_TIMEOUT_MS))
    return readJson(response)
  }

  async events(): Promise<ReadableStream<Uint8Array>> {
    const response = await this.fetch('GET', '/api/event')
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel()
      throw new Error('OpenCode server did not provide an event stream')
    }
    return response.body
  }

  private async fetch(method: string, path: string, body?: unknown, timeout?: AbortSignal) {
    const signal = timeout ? AbortSignal.any([this.signal, timeout]) : this.signal
    this.authorization ??= isLoopback(this.base.hostname)
      ? readPassword(this.env, this.base).then((value) =>
          value ? `Basic ${Buffer.from(`opencode:${value}`).toString('base64')}` : undefined
        )
      : Promise.resolve(undefined)
    const authorization = await this.authorization
    const response = await fetch(new URL(path.slice(1), this.base), {
      method,
      headers: {
        accept: path === '/api/event' ? 'text/event-stream' : 'application/json',
        ...(authorization ? { authorization } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      redirect: 'error',
      signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }).catch(() => {
      signal.throwIfAborted()
      throw new Error('Could not connect to the external OpenCode server')
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      if (response.status === 401 || response.status === 403) {
        throw new AcpAuthRequiredError('OpenCode server authentication was rejected')
      }
      throw new AcpAgentError(
        response.status === 404 ? -32002 : response.status === 400 ? -32602 : -32603,
        `OpenCode server rejected the request (HTTP ${response.status})`
      )
    }
    return response
  }
}

export function verifyOpenCodeExternalServer(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  signal: AbortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
): Promise<{ version: string; pid: number }> {
  return new OpenCodeServerHttp(url, env, signal).info()
}

export async function readOpenCodeServerEvents(
  body: ReadableStream<Uint8Array>,
  deliver: (event: unknown) => void,
  waitUntilReading: () => Promise<void>
): Promise<void> {
  const reader = body.getReader()
  const lines = new SearchSubprocessLineAccumulator(MAX_RESPONSE_BYTES)
  let data: string[] = []
  let bytes = 0
  try {
    for (;;) {
      await waitUntilReading()
      const chunk = await reader.read()
      if (chunk.done) {
        throw new Error('The OpenCode server event stream closed')
      }
      if (
        !lines.push(Buffer.from(chunk.value), (line) => {
          const text = line.replace(/\r$/, '')
          if (text.startsWith('data:')) {
            const payload = text.slice(5).trimStart()
            bytes += Buffer.byteLength(payload)
            if (bytes > MAX_RESPONSE_BYTES) {
              throw new Error('OpenCode server event exceeded its size limit')
            }
            data.push(payload)
          } else if (text === '' && data.length > 0) {
            deliver(JSON.parse(data.join('\n')))
            data = []
            bytes = 0
          }
        })
      ) {
        throw new Error('OpenCode server event exceeded its size limit')
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
