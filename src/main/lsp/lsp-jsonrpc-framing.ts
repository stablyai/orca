import { StringDecoder } from 'node:string_decoder'
import { isRecord } from './lsp-protocol-payloads'

export type JsonRpcId = number | string

export type JsonRpcRequest = {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: unknown
}

export type JsonRpcNotification = {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export type JsonRpcResponse = {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: { code: number; message: string }
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse

function parseContentLength(header: string): number | null {
  const match = /(?:^|\r\n)Content-Length:\s*(\d+)/i.exec(header)
  if (!match) {
    return null
  }
  const length = Number(match[1])
  return Number.isFinite(length) && length >= 0 ? length : null
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return typeof value === 'number' || typeof value === 'string'
}

function parseJsonRpcError(value: unknown): { code: number; message: string } | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (typeof value.code === 'number' && typeof value.message === 'string') {
    return { code: value.code, message: value.message }
  }
  return undefined
}

function parseJsonRpcMessage(raw: string): JsonRpcMessage | null {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) {
    return null
  }
  const id = isJsonRpcId(parsed.id) ? parsed.id : null
  const method = typeof parsed.method === 'string' ? parsed.method : null
  if (id !== null && method === null) {
    const error = parseJsonRpcError(parsed.error)
    return {
      jsonrpc: '2.0',
      id,
      ...('result' in parsed ? { result: parsed.result } : {}),
      ...(error ? { error } : {})
    }
  }
  if (id !== null && method !== null) {
    return {
      jsonrpc: '2.0',
      id,
      method,
      ...('params' in parsed ? { params: parsed.params } : {})
    }
  }
  if (method !== null) {
    return {
      jsonrpc: '2.0',
      method,
      ...('params' in parsed ? { params: parsed.params } : {})
    }
  }
  return null
}

export function encodeJsonRpcMessage(message: JsonRpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf-8')
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf-8')
  return Buffer.concat([header, body])
}

const MAX_NON_PROTOCOL_BYTES = 4_096

export class JsonRpcFrameDecoder {
  private buffer = Buffer.alloc(0)
  private discardedOutput = ''

  push(chunk: Buffer, onMessage: (message: JsonRpcMessage) => void): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) {
        return
      }
      const header = this.buffer.subarray(0, headerEnd).toString('utf-8')
      const contentLength = parseContentLength(header)
      if (contentLength === null) {
        if (this.discardedOutput.length < MAX_NON_PROTOCOL_BYTES) {
          this.discardedOutput += `${header}\n`
        }
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const messageStart = headerEnd + 4
      const messageEnd = messageStart + contentLength
      if (this.buffer.length < messageEnd) {
        return
      }
      const raw = this.buffer.subarray(messageStart, messageEnd).toString('utf-8')
      this.buffer = this.buffer.subarray(messageEnd)
      try {
        const message = parseJsonRpcMessage(raw)
        if (message) {
          onMessage(message)
        }
      } catch (error) {
        console.warn('[lsp] failed to parse server message', error)
      }
    }
  }

  getNonProtocolOutput(): string | null {
    const decoder = new StringDecoder('utf8')
    const tail = (decoder.write(this.buffer) + decoder.end()).trim()
    const tailText = /^Content-Length:/i.test(tail) ? '' : tail
    const combined = [this.discardedOutput.trim(), tailText].filter(Boolean).join('\n').trim()
    return combined || null
  }
}
