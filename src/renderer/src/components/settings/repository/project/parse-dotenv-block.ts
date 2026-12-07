export const PROJECT_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/

export type ParsedDotenvBlock = {
  entries: [string, string][]
  skippedCount: number
}

const DOUBLE_QUOTE_ESCAPES: Record<string, string> = {
  '\\': '\\',
  '"': '"',
  n: '\n',
  r: '\r',
  t: '\t'
}

function isBlankOrComment(rest: string): boolean {
  const tail = rest.trimStart()
  return tail === '' || tail.startsWith('#')
}

// Why: double-quoted escapes are decoded in one left-to-right pass so "\\n" stays a literal
// backslash + n. The first closing quote followed only by whitespace or a comment ends the value,
// so inner quotes like KEY='it's' survive, and a final \" ("C:\dir\") still closes the value.
function readQuoted(value: string, quote: string): string | null {
  let body = ''
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index]
    if (quote === '"' && char === '\\' && index + 2 < value.length) {
      const next = value[index + 1]
      body += DOUBLE_QUOTE_ESCAPES[next] ?? char + next
      index += 1
    } else if (char === quote && isBlankOrComment(value.slice(index + 1))) {
      return body
    } else {
      body += char
    }
  }
  return null
}

function unquoteDotenvValue(raw: string): string {
  const trimmed = raw.trim()
  const quote = trimmed[0]
  if (quote === '"' || quote === "'" || quote === '`') {
    const quoted = readQuoted(trimmed, quote)
    if (quoted !== null) {
      return quoted
    }
  }
  // Unquoted # starts a comment only after whitespace, so KEY=#fff and URL fragments survive.
  const commentStart = raw.search(/\s#/)
  return (commentStart === -1 ? raw : raw.slice(0, commentStart)).trim()
}

/** Parses KEY=VALUE lines from pasted or imported .env content. */
export function parseDotenvBlock(text: string): ParsedDotenvBlock {
  const map = new Map<string, string>()
  let skippedCount = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const stripped = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = stripped.indexOf('=')
    if (eqIndex <= 0) {
      skippedCount += 1
      continue
    }
    const key = stripped.slice(0, eqIndex).trim().toUpperCase()
    if (!PROJECT_ENV_NAME_RE.test(key)) {
      skippedCount += 1
      continue
    }
    const value = unquoteDotenvValue(stripped.slice(eqIndex + 1))
    map.set(key, value)
  }

  return {
    entries: [...map.entries()],
    skippedCount
  }
}
