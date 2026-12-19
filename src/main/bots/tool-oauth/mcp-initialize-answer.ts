// An MCP server's answer to Orca's `initialize`, read within a size cap.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

/** The `serverInfo` of an MCP initialize result: untrusted text from the server. */
export type BotToolServerInfo = { name: string; title?: string }

// The initialize answer is small: a response past this many characters isn't one.
const INITIALIZE_CHARS = 64 * 1024
const InitializeResponse = lazyZodSchema(() =>
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.literal(1),
    result: z.unknown()
  })
)

type InitializeAnswer = { serverInfo: BotToolServerInfo; protocolVersion: string }

/** The JSON-RPC answer to our `initialize`, carrying a complete MCP initialize result; else null. */
const initializeResult = async (text: string): Promise<InitializeAnswer | null> => {
  try {
    const response = InitializeResponse.safeParse(JSON.parse(text))
    if (!response.success) {
      return null
    }
    const { InitializeResultSchema } = await import('@modelcontextprotocol/sdk/types.js')
    const result = InitializeResultSchema.safeParse(response.data.result)
    if (!result.success) {
      return null
    }
    const { name, title } = result.data.serverInfo
    return {
      serverInfo: { name, ...(typeof title === 'string' ? { title } : {}) },
      protocolVersion: result.data.protocolVersion
    }
  } catch {
    return null
  }
}

/** SSE lines as they arrive: CR, LF or CRLF ends one, a CRLF split across chunks too. */
function sseLines(): (chunk: string, done: boolean) => string[] {
  let line = ''
  let afterCr = false
  return (chunk: string, done: boolean): string[] => {
    const lines: string[] = []
    for (const char of chunk) {
      const lf = char === '\n'
      if (afterCr && lf) {
        afterCr = false
        continue
      }
      afterCr = char === '\r'
      if (afterCr || lf) {
        lines.push(line)
        line = ''
      } else {
        line += char
      }
    }
    if (done && line) {
      lines.push(line, '')
    }
    return lines
  }
}

/**
 * The body's `initialize` result, JSON or the first matching SSE event; stops there, as a stream may
 * stay open.
 */
export async function answersInitialize(response: Response): Promise<InitializeAnswer | null> {
  const type = response.headers.get('content-type') ?? ''
  const sse = /^text\/event-stream/i.test(type)
  if (!sse && !/^application\/json/i.test(type)) {
    return null
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return null
  }
  const decoder = new TextDecoder()
  const lines = sseLines()
  // Every decoded character counts, separators too, before anything is parsed.
  let read = 0
  let json = ''
  // The current SSE event's data lines.
  let data: string[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      const text =
        (value ? decoder.decode(value, { stream: true }) : '') + (done ? decoder.decode() : '')
      read += text.length
      if (read > INITIALIZE_CHARS) {
        return null
      }
      if (!sse) {
        json += text
        if (done) {
          return await initializeResult(json)
        }
        continue
      }
      for (const line of lines(text, done)) {
        if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        } else if (line === '') {
          // A blank line ends an event; a later event may be the answer.
          const result = data.length > 0 ? await initializeResult(data.join('\n')) : null
          if (result) {
            return result
          }
          data = []
        }
      }
      if (done) {
        return null
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
