export const PROJECT_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/

export type ParsedDotenvBlock = {
  entries: [string, string][]
  skippedCount: number
}

function unquoteDotenvValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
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
