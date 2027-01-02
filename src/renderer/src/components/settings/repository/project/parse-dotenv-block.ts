// A plain object cannot hold `__proto__`.
export const PROJECT_ENV_NAME_RE = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]{0,127}$/

type ParsedDotenvBlock = {
  entries: [string, string][]
  /** 1-based line numbers. Text before `=` can be part of a secret value, so it is not returned. */
  skippedLines: number[]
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

// The first unescaped quote in text at or after from. In a double-quoted value a backslash escapes
// whatever character follows it.
function firstBareQuote(text: string, quote: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (quote === '"' && text[index] === '\\' && index + 1 < text.length) {
      index += 1
    } else if (text[index] === quote) {
      return index
    }
  }
  return -1
}

// Why: like dotenv, a multi-line value (a PEM key) ends at the first bare quote after the opening
// one, and only if a comment or nothing follows it. Otherwise the line keeps its raw value, so a
// stray quote cannot merge later lines into this one. The scan stops at the next line holding a
// bare quote of this kind, which every later opening line does, so each line is scanned once.
function readMultilineValue(
  lines: string[],
  lineIndex: number,
  opening: string,
  quote: string
): { value: string; lastLine: number } | null {
  if (firstBareQuote(opening, quote, 1) !== -1) {
    return null
  }
  for (let lastLine = lineIndex + 1; lastLine < lines.length; lastLine += 1) {
    const closeAt = firstBareQuote(lines[lastLine], quote, 0)
    if (closeAt === -1) {
      continue
    }
    if (!isBlankOrComment(lines[lastLine].slice(closeAt + 1))) {
      return null
    }
    const value = readQuoted(
      [opening, ...lines.slice(lineIndex + 1, lastLine + 1)].join('\n'),
      quote
    )
    return value === null ? null : { value, lastLine }
  }
  return null
}

// Unquoted # starts a comment only after whitespace, so KEY=#fff and URL fragments survive.
function stripInlineComment(raw: string): string {
  const commentStart = raw.search(/\s#/)
  return (commentStart === -1 ? raw : raw.slice(0, commentStart)).trim()
}

/** Parses KEY=VALUE lines from pasted or imported .env content. */
export function parseDotenvBlock(text: string): ParsedDotenvBlock {
  const map = new Map<string, string>()
  const skippedLines: number[] = []
  const lines = text.split(/\r?\n/)

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    // Keep trailing spaces: they belong to a quoted value that continues on the next line.
    const line = lines[lineIndex].trimStart()
    if (!line || line.startsWith('#')) {
      continue
    }
    const stripped = line.replace(/^export[ \t]\s*/, '')
    const eqIndex = stripped.indexOf('=')
    if (eqIndex <= 0) {
      skippedLines.push(lineIndex + 1)
      continue
    }
    // Programs read a name with its case, as Terraform does with TF_VAR_region.
    const key = stripped.slice(0, eqIndex).trim()
    if (!PROJECT_ENV_NAME_RE.test(key)) {
      skippedLines.push(lineIndex + 1)
      continue
    }
    const rawValue = stripped.slice(eqIndex + 1)
    const opening = rawValue.trimStart()
    const quote = opening[0]
    const isQuoted = quote === '"' || quote === "'" || quote === '`'
    const singleLine = isQuoted ? readQuoted(opening.trimEnd(), quote) : null
    if (singleLine !== null) {
      map.set(key, singleLine)
      continue
    }
    const multiline = isQuoted ? readMultilineValue(lines, lineIndex, opening, quote) : null
    if (multiline) {
      map.set(key, multiline.value)
      lineIndex = multiline.lastLine
      continue
    }
    map.set(key, stripInlineComment(rawValue))
  }

  return {
    entries: [...map.entries()],
    skippedLines
  }
}
