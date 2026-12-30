// Decodes Gmail's attachment answer (`{ "data": "<base64url>" }`) a slice per event-loop turn, so a
// large file never holds the host's main thread.
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import type { JsonToken } from '#shared/json-stream/streaming-json-parser'

const SLICE_BYTES = 256 * 1024

/** The attachment's bytes, or null when the answer is not JSON or holds no `data` text. */
export async function gmailAttachmentBytes(answer: Uint8Array): Promise<Buffer | null> {
  const { createStreamingJsonParser } = await import('#shared/json-stream/streaming-json-parser')
  const parser = createStreamingJsonParser({
    packStrings: false,
    streamKeys: false,
    streamNumbers: false
  })
  const json = Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength)
  const bytes = Buffer.allocUnsafeSlow(Math.ceil((json.length * 3) / 4))
  let written = 0
  let depth = 0
  let key = ''
  let found = false
  let inData = false
  let pending = ''
  const read = (input: string | null): void => {
    const pieces = [pending]
    const onToken = (token: JsonToken): void => {
      switch (token.name) {
        case 'startObject':
        case 'startArray':
          depth += 1
          break
        case 'endObject':
        case 'endArray':
          depth -= 1
          break
        case 'keyValue':
          key = token.value
          break
        case 'startString':
          inData = depth === 1 && key === 'data'
          found ||= inData
          break
        case 'stringChunk':
          if (inData) {
            pieces.push(token.value)
          }
          break
        case 'endString':
          inData = false
      }
    }
    if (input === null) {
      parser.end(onToken)
    } else {
      parser.write(input, onToken)
    }
    // Only base64 characters, as groups of four are counted; one cut by the slice waits for its rest.
    const text = pieces.join('').replace(/[^\w+/-]+/g, '')
    const whole = input === null ? text.length : text.length - (text.length % 4)
    written += bytes.write(text.slice(0, whole), written, 'base64url')
    pending = text.slice(whole)
  }
  try {
    for (let offset = 0; offset < json.length; offset += SLICE_BYTES) {
      // Structure, keys and base64 are ASCII, so no slice can cut a character that matters.
      read(json.toString('latin1', offset, offset + SLICE_BYTES))
      await yieldToEventLoop()
    }
    read(null)
  } catch {
    return null
  }
  return found ? bytes.subarray(0, written) : null
}
