// No imports: the desktop-served page bundles this file too.

const MAX_FRAMES = 40
// V8 and Hermes: "at fn (script:1:2)" or "at script:1:2"; Hermes bytecode adds "address at".
const AT_FRAME = /^at (?:(.*?) \()?(?:address at )?([^\s()]+?)(:\d+:\d+)\)?$/
// WebKit: "fn@script:1:2".
const WEBKIT_FRAME = /^([^\s@]*)@([^\s()]+?)(:\d+:\d+)$/
// What an engine prints for a function; anything else on a frame line is not a name.
const FUNCTION_NAME = /^(?:async |new )?[\w$.<>]{1,80}(?: \[as [\w$]{1,40}\])?$/

function scriptName(location: string): string {
  // Metro's dev URL carries its options after "//&"; a query never names the script.
  const withoutQuery = location.split('//&', 1)[0]!.split(/[?#]/, 1)[0]!
  // A URL's host is not a file name: "https://host:1:2" has no script to name.
  const path = withoutQuery.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '/')
  return path.slice(path.lastIndexOf('/') + 1) || 'unknown'
}

/** Only frames, each naming its script by file name: no message text, host, path or query can ride along. */
export function normalizeCrashStack(stack: unknown): string {
  if (typeof stack !== 'string') {
    return ''
  }
  const frames: string[] = []
  for (const raw of stack.split(/\r?\n/)) {
    // A stack opens with the error's message, whose lines can end like a location too.
    const match = AT_FRAME.exec(raw.trim()) ?? WEBKIT_FRAME.exec(raw.trim())
    if (!match) {
      continue
    }
    const fn = match[1] !== undefined && FUNCTION_NAME.test(match[1]) ? match[1] : '<anonymous>'
    frames.push(`at ${fn} (${scriptName(match[2]!)}${match[3]})`)
    if (frames.length === MAX_FRAMES) {
      break
    }
  }
  return frames.join('\n')
}
