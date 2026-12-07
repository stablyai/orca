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
  // A bare variable still crosses the 5.1 native argv boundary, and cmd.exe strips the same quotes.
  return (
    `--${flagName} is not valid JSON: its quotes are missing.\n` +
    'If you ran this from Windows PowerShell 5.1, it strips inner quotes from a literal and from a ' +
    'variable when it builds a native command line. cmd.exe strips those quotes too.\n' +
    `From PowerShell 5.1, escape each inner quote as \\" when the JSON has no spaces: orca ... --${flagName} '{\\"a\\":1}'. When the value contains spaces, stop parsing with --%: orca ... --% --${flagName} "{\\"a\\": \\"x y\\"}".\n` +
    'PowerShell 7.3+ and Git Bash keep a single-quoted JSON value. Do not use \\" there; PowerShell 7.3+ would keep the backslash.'
  )
}
