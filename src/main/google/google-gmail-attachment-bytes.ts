// Decodes Gmail's attachment answer (`{ "data": "<base64url>" }`) a slice per event-loop turn, so a
// large file never holds the host's main thread.
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'

const SLICE_BYTES = 256 * 1024

/** The attachment's bytes, or null when the answer is not JSON or holds no `data` text. */
export async function gmailAttachmentBytes(answer: Uint8Array): Promise<Buffer | null> {
  const [{ default: parser }, { default: exec }, { none }] = await Promise.all([
    import('stream-json/core/parser.js'),
    import('stream-chain/exec.js'),
    import('stream-chain/defs.js')
  ])
  const parse = exec(parser({ packStrings: false, streamKeys: false }))
  const json = Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength)
  const bytes = Buffer.allocUnsafeSlow(Math.ceil((json.length * 3) / 4))
  let written = 0
  let depth = 0
  let key = ''
  let found = false
  let inData = false
  let pending = ''
  const read = (input: string | typeof none): void => {
    const pieces = [pending]
    parse(input, (token) => {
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
    })
    // Only base64 characters, as groups of four are counted; one cut by the slice waits for its rest.
    const text = pieces.join('').replace(/[^\w+/-]+/g, '')
    const whole = input === none ? text.length : text.length - (text.length % 4)
    written += bytes.write(text.slice(0, whole), written, 'base64url')
    pending = text.slice(whole)
  }
  try {
    for (let offset = 0; offset < json.length; offset += SLICE_BYTES) {
      // Structure, keys and base64 are ASCII, so no slice can cut a character that matters.
      read(json.toString('latin1', offset, offset + SLICE_BYTES))
      await yieldToEventLoop()
    }
    read(none)
  } catch {
    return null
  }
  return found ? bytes.subarray(0, written) : null
}
