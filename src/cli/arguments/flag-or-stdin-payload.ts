import { getRequiredStringFlag, getRequiredStringFlagAllowingEmpty } from './flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { decodeTextWithByteOrderMark } from '../../shared/text/byte-order-mark'

/** Reads `--<name>`, or stdin for `--<name>-stdin` so secrets stay out of argv and shell history. */
export async function getFlagOrStdinPayload(
  flags: Map<string, string | boolean>,
  name: 'input' | 'text' | 'value',
  {
    allowEmptyStdin = false,
    trimTrailingNewline = false
  }: { allowEmptyStdin?: boolean; trimTrailingNewline?: boolean } = {}
): Promise<string> {
  const stdinFlag = `${name}-stdin`
  if (flags.has(stdinFlag)) {
    if (flags.has(name)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Use either --${name} or --${stdinFlag}, not both`
      )
    }
    const raw = await readStdin('payload')
    // Secret readers (`pass`, `op read`, `echo`) end with a newline that breaks number/date inputs.
    const payload = trimTrailingNewline ? raw.replace(/\r?\n$/, '') : raw
    // An empty pipe usually means the secret reader failed; don't silently clear the field.
    if (payload.length === 0 && !allowEmptyStdin) {
      throw new RuntimeClientError('invalid_argument', `Missing ${name} from stdin`)
    }
    return payload
  }
  return name === 'value'
    ? getRequiredStringFlagAllowingEmpty(flags, name)
    : getRequiredStringFlag(flags, name)
}

export async function readStdin(label: string, options?: { fatal: boolean }): Promise<string> {
  if (process.stdin.isTTY) {
    throw new RuntimeClientError('invalid_argument', `stdin ${label} requested but stdin is a TTY`)
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  return decodeInputText(Buffer.concat(chunks), 'stdin', options)
}

export function unreadableInputError(source: string, error: unknown): RuntimeClientError {
  const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
  return new RuntimeClientError('invalid_argument', `Could not read ${source}: ${reason}`)
}

/** File or stdin text in UTF-8, or UTF-16 with a BOM as Windows PowerShell 5.1 saves it.
 *  Fatal by default: replacement characters would silently change the values a command sends. */
export function decodeInputText(
  bytes: Uint8Array,
  source: string,
  options = { fatal: true }
): string {
  let text: string | undefined
  try {
    text = decodeTextWithByteOrderMark(bytes, options)
  } catch (error) {
    throw unreadableInputError(source, error)
  }
  if (text === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${source} is UTF-32 text. Save it as UTF-8 and try again.`
    )
  }
  return text
}
