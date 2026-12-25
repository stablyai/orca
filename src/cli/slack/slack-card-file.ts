import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  SLACK_CARD_LIMITS,
  validateSlackCard,
  type SlackCard
} from '../../shared/connector-slack-card'
import { errorMessage } from '../../shared/errors/error-message'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { decodeInputText } from '../arguments/flag-or-stdin-payload'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'
import { refuseForwardedShell } from './slack-action-files'

// Well above any valid card (~45 KiB), preventing unbounded file/stdin reads before JSON parsing.
const MAX_CARD_FILE_BYTES = 256 * 1024
const READ_CHUNK_BYTES = 16 * 1024
type InputLimit = { label: string; maxBytes: number }
const CARD_FILE_LIMIT = { label: 'card', maxBytes: MAX_CARD_FILE_BYTES }
const CARD_TEXT_LIMIT = {
  label: '--text-file',
  maxBytes: 4 * SLACK_CARD_LIMITS.maxTextChars + Buffer.byteLength('\uFEFF')
}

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
  const message = errorMessage(error)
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

function tooLargeCardError(kind: 'input' | 'file', limit: InputLimit): RuntimeClientError {
  const issues = [`${limit.label}: ${kind} exceeds ${limit.maxBytes} bytes`]
  return new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
}

export async function readBoundedStdin(
  stream: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin,
  limit: InputLimit = CARD_FILE_LIMIT
): Promise<string> {
  if (stream.isTTY) {
    throw new RuntimeClientError(
      'invalid_argument',
      `stdin ${limit.label} requested but stdin is a TTY`
    )
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.length
    if (total > limit.maxBytes) {
      stream.destroy?.()
      throw tooLargeCardError('input', limit)
    }
    chunks.push(buf)
  }
  return decodeInputText(Buffer.concat(chunks, total), 'stdin')
}

async function readBoundedFile(resolved: string, limit: InputLimit): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(resolved, 'r')
  } catch (error) {
    const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
  }
  try {
    const info = await handle.stat()
    if (info.isFile() && info.size > limit.maxBytes) {
      throw tooLargeCardError('file', limit)
    }
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const remaining = limit.maxBytes + 1 - total
      const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining))
      const { bytesRead } = await handle.read(buf, 0, buf.length, null)
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
      if (total > limit.maxBytes) {
        throw tooLargeCardError('file', limit)
      }
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
    return decodeInputText(Buffer.concat(chunks, total), resolved)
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
  limit: InputLimit,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin
): Promise<string> {
  if (path === '-') {
    return readBoundedStdin(stdin, limit)
  }
  const isWslCaller = Boolean(getWslCallerDistro(cwd))
  if (!isWslCaller) {
    refuseForwardedShell()
  }
  const isWslLinuxPath = Boolean(isWslCaller && path.startsWith('/') && !path.startsWith('//'))
  const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
  return readBoundedFile(resolved, limit)
}

export function readSlackCardTextFile(path: string, cwd: string): Promise<string> {
  return readCardInput(path, cwd, CARD_TEXT_LIMIT)
}

export async function readSlackCardFile(
  path: string,
  cwd: string,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; destroy?: () => void } = process.stdin
): Promise<SlackCard> {
  const raw = await readCardInput(path, cwd, CARD_FILE_LIMIT, stdin)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const issues = [describeJsonParseError(raw, error)]
    throw new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
  }
  return checkedCard(parsed)
}

// The service takes a card on its own, so a post's optional text goes inside it.
export function withSlackCardText(card: SlackCard, text: string): SlackCard {
  return checkedCard({ ...card, blocks: [{ type: 'text', text }, ...card.blocks] })
}

function checkedCard(input: unknown): SlackCard {
  const result = validateSlackCard(input)
  if (!result.ok) {
    throw new RuntimeClientError('invalid_card', formatCardIssues(result.issues), {
      issues: result.issues
    })
  }
  return result.card
}
