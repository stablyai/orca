import { Lexer, type Token, type Tokens } from 'marked'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-client-limits'

// Match the connector action text ceiling and never parse an unbounded post on the main process.
const MAX_TEXT_LENGTH = 40_000

function isTable(token: Token): token is Tokens.Table {
  return token.type === 'table'
}

function row(cells: readonly Tokens.TableCell[]): string {
  return cells.map((cell) => cell.text || '—').join(' · ')
}

function asList(table: Tokens.Table): string {
  if (table.rows.length === 0) {
    return table.raw
  }
  // GFM discards surplus cells. Preserve the whole source rather than silently losing a value
  // (including a pipe in a code span or a Slack link that wasn't escaped for Markdown).
  const lines = table.raw.trimEnd().split('\n')
  for (const line of lines.slice(2)) {
    const fields = line
      .trim()
      .replace(/\\./g, '_')
      .replace(/^\||\|$/g, '')
      .split('|')
    if (fields.length > table.header.length) {
      return table.raw
    }
  }
  const tail = table.raw.slice(table.raw.trimEnd().length)
  return [row(table.header), ...table.rows.map((cells) => `• ${row(cells)}`)].join('\n') + tail
}

/** Format only top-level GFM tables in message prose. Code, cards and stored replies stay as written. */
export function slackTableLists(text: string): string {
  if (
    text.length > MAX_TEXT_LENGTH ||
    !text.includes('|') ||
    !text.includes('-') ||
    !text.includes('\n')
  ) {
    return text
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)
  // Bound work on the host: the lexer pads each short row to the width of the header.
  if (
    lines.length > 2048 ||
    !lines.some((line) => line.includes('|') && line.includes('-') && /^[|:\t -]+$/.test(line)) ||
    lines.some((line) => line.split('|').length * lines.length > 16384)
  ) {
    return text
  }
  const source = lines.join('\n')
  if (source.includes('\r') || (newline === '\r\n' && lines.some((line) => line.includes('\n')))) {
    return text
  }
  let tokens: Token[]
  try {
    tokens = new Lexer({ gfm: true }).blockTokens(source)
  } catch {
    // Formatting is optional: an unsupported Markdown construct cannot block delivery.
    return text
  }
  if (!tokens.some(isTable) || tokens.map((token) => token.raw).join('') !== source) {
    return text
  }
  const result = tokens
    .map((token) => (isTable(token) ? asList(token) : token.raw))
    .join('')
    .replaceAll('\n', newline)
  // A list must not truncate an answer which would have fit, even on older clouds.
  const budget = Math.max(
    CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes,
    Buffer.byteLength(text)
  )
  return result.length <= MAX_TEXT_LENGTH && Buffer.byteLength(result) <= budget ? result : text
}
