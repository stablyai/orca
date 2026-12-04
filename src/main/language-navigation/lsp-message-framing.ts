const MAX_HEADER_BYTES = 8 * 1024
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024
const HEADER_END = '\r\n\r\n'

export type LanguageServerParams = Record<string, unknown>

export type LanguageServerResponse =
  | { id: string | number; result: unknown }
  | { id: string | number; error: { code: number; message: string } }

export type LanguageServerMessage =
  | { id?: number; method: string; params?: LanguageServerParams }
  | LanguageServerResponse

export function encodeLanguageServerMessage(message: LanguageServerMessage): Buffer {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
  if (body.length > MAX_MESSAGE_BYTES) {
    throw new Error('Language server message exceeds the size limit')
  }
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}${HEADER_END}`), body])
}

export function createLanguageServerMessageReader(onMessage: (value: unknown) => void) {
  let header = ''
  let body: Buffer | undefined
  let written = 0

  return (chunk: Buffer): void => {
    let offset = 0
    while (offset < chunk.length) {
      if (!body) {
        header += String.fromCharCode(chunk[offset++])
        if (header.length > MAX_HEADER_BYTES) {
          throw new Error('Language server response header exceeds the size limit')
        }
        if (!header.endsWith(HEADER_END)) {
          continue
        }
        const lengths = header.match(/^Content-Length:[ \t]*(\d+)[ \t]*\r$/gim)
        const length = lengths?.length === 1 ? Number(lengths[0].split(':')[1]) : 0
        if (!Number.isSafeInteger(length) || length < 1 || length > MAX_MESSAGE_BYTES) {
          throw new Error('Invalid language server response length')
        }
        header = ''
        body = Buffer.allocUnsafe(length)
        written = 0
      }
      const count = Math.min(chunk.length - offset, body.length - written)
      chunk.copy(body, written, offset, offset + count)
      offset += count
      written += count
      if (written === body.length) {
        const message: unknown = JSON.parse(body.toString('utf8'))
        body = undefined
        onMessage(message)
      }
    }
  }
}
