import { record } from './mcp-skill-entries'

export function parsedMessage(text: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(text))
  } catch {
    return null
  }
}

/** A well-formed JSON-RPC 2.0 answer to request `id`: a result, or an error with a numeric code and a string message. */
export function isAnswerTo(message: Record<string, unknown> | null, id: number): boolean {
  if (!message || message.jsonrpc !== '2.0' || message.id !== id) {
    return false
  }
  if ('result' in message) {
    return !('error' in message)
  }
  const error = record(message.error)
  return typeof error?.code === 'number' && typeof error.message === 'string'
}

/** The answer to request `id` in an SSE stream; stops reading at the first event that carries it. */
export async function sseAnswer(
  response: Response,
  id: number,
  maxBytes: number
): Promise<Record<string, unknown> | null> {
  const reader = response.body?.getReader()
  if (!reader) {
    return null
  }
  const decoder = new TextDecoder()
  let size = 0
  // The unfinished event as pieces, joined only when a blank line completes it, so work stays linear.
  let parts: string[] = []
  let last = ''
  let skipLf = false
  for (;;) {
    const { done, value } = await reader.read()
    let text = done ? decoder.decode() : decoder.decode(value, { stream: true })
    if (!done) {
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new Error('The server’s answer is too large.')
      }
    }
    if (skipLf && text.startsWith('\n')) {
      text = text.slice(1)
      skipLf = false
    }
    if (text) {
      skipLf = text.endsWith('\r')
    }
    text = text.replace(/\r\n?/g, '\n')
    const completes = (last + text).includes('\n\n')
    if (text) {
      last = text.slice(-1)
    }
    if (!completes && !done) {
      parts.push(text)
      continue
    }
    const events = [...parts, text].join('').split('\n\n')
    parts = done ? [] : [events.pop()!]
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

/** The response to request `id` in an SSE body: the first event that is a well-formed answer to it. */
export function sseResponseFor(id: number, body: string): Record<string, unknown> | null {
  for (const event of body.replace(/\r\n?/g, '\n').split('\n\n')) {
    const data = event
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n')
    const message = data ? parsedMessage(data) : null
    if (message && isAnswerTo(message, id)) {
      return message
    }
  }
  return null
}
