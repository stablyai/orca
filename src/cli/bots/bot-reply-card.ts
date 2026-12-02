// `orca bot reply --card-file <path|->`: reads and validates a Slack reply card before anything posts.
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { validateSlackCard, type SlackCard } from '../../shared/connector-slack-card'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { readStdin } from '../arguments/flag-or-stdin-payload'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'

// Well above any valid card (~45 KiB), preventing unbounded file/stdin reads before JSON parsing.
const MAX_CARD_FILE_BYTES = 256 * 1024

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
  parseJsonc(raw, parseErrors, { allowTrailingComma: false, disallowComments: true })
  if (parseErrors.length > 0) {
    const { line, column } = lineAndColumnAt(raw, parseErrors[0]!.offset)
    return `card: invalid JSON at line ${line}, column ${column} (${message})`
  }
  return `card: invalid JSON (${message})`
}

async function readCardInput(path: string, cwd: string): Promise<string> {
  if (path === '-') {
    const raw = await readStdin('card')
    const byteLength = Buffer.byteLength(raw, 'utf8')
    if (byteLength > MAX_CARD_FILE_BYTES) {
      const issues = [`card: input is ${byteLength} bytes; at most ${MAX_CARD_FILE_BYTES} bytes`]
      throw new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
    }
    return raw
  }
  const isWslLinuxPath = Boolean(
    getWslCallerDistro(cwd) && path.startsWith('/') && !path.startsWith('//')
  )
  const resolved = !isWslLinuxPath && isAbsolute(path) ? path : resolveCallerFilePath(path, cwd)
  try {
    const info = await stat(resolved)
    if (info.size > MAX_CARD_FILE_BYTES) {
      const issues = [`card: file is ${info.size} bytes; at most ${MAX_CARD_FILE_BYTES} bytes`]
      throw new RuntimeClientError('invalid_card', formatCardIssues(issues), { issues })
    }
    return await readFile(resolved, 'utf8')
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    const reason = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    throw new RuntimeClientError('invalid_argument', `Could not read ${resolved}: ${reason}`)
  }
}

/** Undefined without --card-file. Checked here before anything posts so an invalid card sends nothing. */
export async function readReplyCard(
  flags: HandlerContext['flags'],
  cwd: string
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
  const raw = await readCardInput(path, cwd)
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
