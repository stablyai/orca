// `orca bot reply --card-file <path|->`: reads and validates a Slack reply card before anything posts.
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { validateSlackCard, type SlackCard } from '../../shared/connector-slack-card'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'
import { refuseForwardedShell } from '../slack/slack-action-files'

// Well above any valid card (~45 KiB), preventing unbounded file/stdin reads before JSON parsing.
export const MAX_CARD_FILE_BYTES = 256 * 1024
const READ_CHUNK_BYTES = 16 * 1024

function formatCardIssues(issues: readonly string[]): string {
  return [
    "The card wasn't posted. Fix these and run the same command again (keep every chart, table and image; shorten or downsample its data):",
    ...issues.map((issue, index) => `${index + 1}. ${issue}`)
  ].join('\n')
}

function lineAndColumnAt(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, text.length))
  let line = 1
  let column = 1
  for (let index = 0; index < clamped; index++) {
    if (text[index] === '\n') {
      line++
      column = 1
    } else {
      column++
    }
  }
  return { line, column }
}

function describeJsonParseError(raw: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message)
  if (lineColMatch) {
    return `card: invalid JSON at line ${lineColMatch[1]}, column ${lineColMatch[2]} (${message})`
  }
  const positionMatch = /position\s+(\d+)/i.exec(message)
  if (positionMatch) {
    const { line, column } = lineAndColumnAt(raw, Number(positionMatch[1]))
    return `card: invalid JSON at line ${line}, column ${column} (${message})`
  }
  const parseErrors: ParseError[] = []
  try {
    parseJsonc(raw, parseErrors, { allowTrailingComma: false, disallowComments: true })
  } catch {
    return `card: invalid JSON (${message})`
  }
  if (parseErrors.length > 0) {
    const { line, column } = lineAndColumnAt(raw, parseErrors[0]!.offset)
    return `card: invalid JSON at line ${line}, column ${column} (${message})`
  }
  return `card: invalid JSON (${message})`
}

function tooLargeCardError(kind: 'input' | 'file'): RuntimeClientError {
  const issues = [`card: ${kind} exceeds ${MAX_CARD_FILE_BYTES} bytes`]
  return new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
}

export async function readBoundedStdin(
  stream: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin,
  maxBytes = MAX_CARD_FILE_BYTES
): Promise<string> {
  if (stream.isTTY) {
    throw new RuntimeClientError('invalid_argument', 'stdin card requested but stdin is a TTY')
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.length
    if (total > maxBytes) {
      stream.destroy?.()
      throw tooLargeCardError('input')
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function readBoundedFile(resolved: string, maxBytes = MAX_CARD_FILE_BYTES): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(resolved, 'r')
  } catch (error) {
    const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
  }
  try {
    const info = await handle.stat()
    if (info.isFile() && info.size > maxBytes) {
      throw tooLargeCardError('file')
    }
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const remaining = maxBytes + 1 - total
      const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining))
      const { bytesRead } = await handle.read(buf, 0, buf.length, null)
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
      if (total > maxBytes) {
        throw tooLargeCardError('file')
      }
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks, total).toString('utf8')
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
  } finally {
    await handle.close()
  }
}

async function readCardInput(
  path: string,
  cwd: string,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin
): Promise<string> {
  if (path === '-') {
    return readBoundedStdin(stdin, MAX_CARD_FILE_BYTES)
  }
  const isWslCaller = Boolean(getWslCallerDistro(cwd))
  if (!isWslCaller) {
    refuseForwardedShell()
  }
  const isWslLinuxPath = Boolean(isWslCaller && path.startsWith('/') && !path.startsWith('//'))
  const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
  return readBoundedFile(resolved, MAX_CARD_FILE_BYTES)
}

/** Undefined without --card-file. Checked here before anything posts so an invalid card sends nothing. */
export async function readReplyCard(
  flags: HandlerContext['flags'],
  cwd: string,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin
): Promise<SlackCard | undefined> {
  if (!flags.has('card-file')) {
    return undefined
  }
  const has = (flag: string) => getOptionalStringFlag(flags, flag) !== undefined
  if (has('text') || flags.has('text-file') || has('file') || has('choice') || has('note')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Send the card in a reply of its own; put any words in its text blocks.'
    )
  }
  if (has('react')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Send the card in a reply of its own; use --react separately.'
    )
  }
  const path = getRequiredStringFlag(flags, 'card-file')
  const raw = withoutByteOrderMark(await readCardInput(path, cwd, stdin))
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const issues = [describeJsonParseError(raw, error)]
    throw new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
  }
  const result = validateSlackCard(parsed)
  if (!result.ok) {
    throw new RuntimeClientError('invalid_card', formatCardIssues(result.issues), {
      issues: result.issues
    })
  }
  return result.card
}
