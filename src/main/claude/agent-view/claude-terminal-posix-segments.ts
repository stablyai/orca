export type PosixCommandSplitResult = { ok: true; segments: string[] } | { ok: false }

/** Split a POSIX command list at unquoted `;`, `&`, `|`, and newline boundaries while respecting quotes, escapes, line continuations, comments, and redirections (`>&`, `<&`, `&>`). */
export function splitPosixCommandSegments(command: string): PosixCommandSplitResult {
  const segments: string[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  let atWordStart = true

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        i++
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }

    if (ch === '\\') {
      if (i + 1 < command.length) {
        // Line continuation (`\<newline>` or `\<CR><LF>`) joins lines rather than ending a command.
        if (command[i + 1] === '\r' && command[i + 2] === '\n') {
          i += 2
        } else {
          i++
        }
        atWordStart = false
        continue
      }
      return { ok: false }
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      atWordStart = false
      continue
    }

    if (ch === '#' && atWordStart) {
      // Unquoted comment runs until the next newline; keep the newline as a command boundary.
      const segment = command.slice(start, i)
      if (segment.trim()) {
        segments.push(segment)
      }
      while (i < command.length && command[i] !== '\n' && command[i] !== '\r') {
        i++
      }
      if (command[i] === '\r' && command[i + 1] === '\n') {
        i++
      }
      start = i + 1
      atWordStart = true
      continue
    }

    if (ch === '(' || ch === ')') {
      return { ok: false }
    }

    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|' || ch === '&') {
      // Redirections `>&`, `<&`, and `&>` are not command separators.
      const prev = i > 0 ? command[i - 1] : ''
      const next = command[i + 1] ?? ''
      if (ch === '&' && (prev === '>' || prev === '<' || next === '>')) {
        atWordStart = false
        continue
      }
      const segment = command.slice(start, i)
      if (segment.trim()) {
        segments.push(segment)
      }
      if (
        (ch === '\r' && next === '\n') ||
        (ch === '&' && next === '&') ||
        (ch === '|' && next === '|')
      ) {
        i++
      }
      start = i + 1
      atWordStart = true
      continue
    }

    atWordStart = ch === ' ' || ch === '\t'
  }

  if (quote) {
    return { ok: false }
  }
  const tail = command.slice(start)
  if (tail.trim()) {
    segments.push(tail)
  }
  return { ok: true, segments }
}
