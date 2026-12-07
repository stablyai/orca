const NON_SECRET_LITERAL_VALUES = new Set([
  'true',
  'false',
  'null',
  'none',
  'undefined',
  'development',
  'production',
  'staging',
  'test',
  'local',
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  'debug',
  'info',
  'warn',
  'error'
])

/** Extracts secret-like values from `.env` content for real-time output scrubbing. */
export function extractDotenvSecretValues(content: string): string[] {
  const values: string[] = []
  const seen = new Set<string>()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line
    const eqIdx = stripped.indexOf('=')
    if (eqIdx <= 0) {
      continue
    }
    let val = stripped.slice(eqIdx + 1).trim()
    if (!stripped.slice(0, eqIdx).trim() || !val) {
      continue
    }
    if (val.startsWith('"') || val.startsWith("'")) {
      const quote = val[0]!
      let endIdx = -1
      for (let i = 1; i < val.length; i += 1) {
        if (val[i] === '\\' && quote === '"' && i + 1 < val.length) {
          i += 1
          continue
        }
        if (val[i] === quote) {
          endIdx = i
          break
        }
      }
      if (endIdx !== -1) {
        val = val.slice(1, endIdx)
      }
    } else {
      const commentIdx = val.indexOf(' #')
      if (commentIdx !== -1) {
        val = val.slice(0, commentIdx).trim()
      }
    }
    if (
      val.length < 8 ||
      NON_SECRET_LITERAL_VALUES.has(val.toLowerCase()) ||
      /^\d+$/.test(val) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^\s]*)?$/i.test(val)
    ) {
      continue
    }
    if (!seen.has(val)) {
      seen.add(val)
      values.push(val)
    }
  }
  return values
}
