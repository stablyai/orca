// PowerShell 5.1 can strip JSON quotes at the native argv boundary; repair would lose type information.

const BARE_TOKEN = /^[A-Za-z0-9_.:+-]+$/
const BARE_OBJECT_ENTRY = /^([A-Za-z0-9_.+-]+):([A-Za-z0-9_.+-]+)$/

function splitEntries(body: string): string[] {
  return body.split(',').map((entry) => entry.trim())
}

export function looksQuoteStripped(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.includes('"')) {
    return false
  }
  const isArray = trimmed.startsWith('[') && trimmed.endsWith(']')
  const isObject = trimmed.startsWith('{') && trimmed.endsWith('}')
  if (!isArray && !isObject) {
    return false
  }
  try {
    JSON.parse(trimmed)
    return false
  } catch {
    const body = trimmed.slice(1, -1).trim()
    if (body.length === 0) {
      return false
    }
    // Re-quoting must yield valid JSON; {a,b} is not a stripped object.
    return isObject
      ? splitEntries(body).every((entry) => BARE_OBJECT_ENTRY.test(entry))
      : splitEntries(body).every((entry) => BARE_TOKEN.test(entry))
  }
}

/** Never echo the value: JSON payloads can contain secrets. */
export function describeQuoteStrippedJsonFlag(flagName: string, raw: string): string | null {
  if (!looksQuoteStripped(raw)) {
    return null
  }
  // Shape alone cannot prove PowerShell was involved; other shells can receive the same invalid input.
  const isArray = raw.trim().startsWith('[')
  const escaped = isArray ? String.raw`'[\"a\",\"b\"]'` : String.raw`'{\"key\":\"value\"}'`
  const spaced = isArray ? String.raw`"[\"a b\",\"c\"]"` : String.raw`"{\"key\":\"a b\"}"`
  return (
    `--${flagName} is not valid JSON: its quotes are missing.\n` +
    'If you ran this from Windows PowerShell 5.1, it strips inner quotes when building a native ' +
    'command line, even from a variable, so a correct value can still arrive damaged.\n' +
    `In Windows PowerShell 5.1, write each inner quote as \\": --${flagName} ${escaped}\n` +
    `If the JSON contains spaces, put --% before the flag instead: --% --${flagName} ${spaced}\n` +
    'Or run the command from PowerShell 7.3+ or Git Bash, which keep the quotes.'
  )
}
