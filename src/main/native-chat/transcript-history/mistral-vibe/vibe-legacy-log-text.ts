// COMPAT(vibe-session-logs): Earlier messages.jsonl files can contain byte-order-marked UTF-16.
const UTF32_BOMS = [
  [0xff, 0xfe, 0x00, 0x00],
  [0x00, 0x00, 0xfe, 0xff]
]

const startsWith = (bytes: Buffer, prefix: readonly number[]): boolean =>
  bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte)

/** Vibe marks no codec; only a byte-order mark or valid UTF-8 names one without guessing. */
function encodingOf(head: Buffer): string {
  if (UTF32_BOMS.some((bom) => startsWith(head, bom))) {
    throw new SyntaxError('Vibe conversation uses an unsupported text encoding')
  }
  return startsWith(head, [0xff, 0xfe])
    ? 'utf-16le'
    : startsWith(head, [0xfe, 0xff])
      ? 'utf-16be'
      : 'utf-8'
}

/**
 * Decodes a log exactly or not at all. For other bytes Vibe guesses a codec from the locale and
 * the content, which changes the text; that guess cannot be repeated here, so the session reports.
 */
export function createVibeLegacyLogDecoder(): {
  write(chunk: Buffer): string
  end(): string
} {
  let decoder: TextDecoder | undefined
  let head: Buffer | undefined = Buffer.alloc(0)
  const decode = (chunk?: Buffer): string => {
    try {
      decoder ??= new TextDecoder(encodingOf(head ?? Buffer.alloc(0)), { fatal: true })
      return chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode()
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw error
      }
      throw new SyntaxError('Vibe conversation text cannot be decoded without altering it')
    }
  }
  return {
    write(chunk) {
      if (!head) {
        return decode(chunk)
      }
      // The longest mark is four bytes; a short first read must not pick the wrong codec.
      head = Buffer.concat([head, chunk])
      if (head.length < 4) {
        return ''
      }
      const text = decode(head)
      head = undefined
      return text
    },
    end() {
      const text = head?.length ? decode(head) : ''
      head = undefined
      return text + decode()
    }
  }
}
