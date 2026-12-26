import { GHOSTTY_BARE_TRUE_KEYS } from './mapper'

export function parseGhosttyConfig(
  content: string,
  allowedKeys?: ReadonlySet<string>
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = Object.create(null)

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }

    const eqIndex = line.indexOf('=')
    if (eqIndex === -1 && !GHOSTTY_BARE_TRUE_KEYS.has(line)) {
      continue
    }

    const key = eqIndex === -1 ? line : line.slice(0, eqIndex).trim()
    if (!key || (allowedKeys && !allowedKeys.has(key))) {
      continue
    }
    // Ghostty only treats whole-line `#` prefixes as comments, so mid-value hashes stay literal.
    let value = eqIndex === -1 ? 'true' : line.slice(eqIndex + 1).trim()

    // Include paths use quotes after the optional prefix, or to escape a literal leading '?'.
    if (
      key !== 'config-file' &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }

    const existing = Object.hasOwn(result, key) ? result[key] : undefined
    if (existing === undefined) {
      result[key] = value
    } else if (Array.isArray(existing)) {
      existing.push(value)
    } else {
      result[key] = [existing, value]
    }
  }

  return result
}
