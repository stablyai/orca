import { RuntimeClientError } from '../runtime/connection/types'
import { decodeInputText } from './flag-or-stdin-payload'

/** Read a single secret from a pipe or redirected file without putting it in argv. */
export async function readSecretFromStdin(
  input: { name: string; label: string; pipeExample: string; maxLength: number },
  stdin: AsyncIterable<unknown> & { isTTY?: boolean } = process.stdin
): Promise<string> {
  if (stdin.isTTY) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Pipe the ${input.label} on stdin, e.g. ${input.pipeExample}`
    )
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    bytes += buffer.length
    if (bytes > input.maxLength * 4) {
      throw new RuntimeClientError('invalid_argument', `That is too long to be ${input.name}`)
    }
    chunks.push(buffer)
  }
  const value = decodeInputText(Buffer.concat(chunks), 'stdin').trim()
  if (!value) {
    throw new RuntimeClientError('invalid_argument', `No ${input.label} on stdin`)
  }
  if (value.length > input.maxLength) {
    throw new RuntimeClientError('invalid_argument', `That is too long to be ${input.name}`)
  }
  // Reject inner whitespace before a provider can echo the secret in a header error.
  if (/[\s\p{Cc}]/u.test(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `That is not ${input.name}: it has spaces or line breaks inside`
    )
  }
  return value
}
