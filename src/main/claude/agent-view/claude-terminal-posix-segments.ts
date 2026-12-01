export type PosixCommandOperator = '|' | '&' | '&&' | '||' | ';' | '\n' | null

export type PosixCommandSegment = {
  text: string
  prevOp: PosixCommandOperator
  nextOp: PosixCommandOperator
}

export type PosixCommandSplitResult = { ok: true; segments: PosixCommandSegment[] } | { ok: false }

const CONTINUATION_OPERATORS = new Set<PosixCommandOperator>(['&&', '||', '|'])

/** Split a POSIX command list at unquoted `;`, `&`, `&&`, `|`, `||`, and newline boundaries while respecting quotes, escapes, line continuations, comments, and redirections (`>&`, `<&`, `&>`, `>|`). */
export function splitPosixCommandSegments(command: string): PosixCommandSplitResult {
  const segments: PosixCommandSegment[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  let atWordStart = true
  let prevOp: PosixCommandOperator = null

  const flushSegment = (end: number, op: PosixCommandOperator): boolean => {
    const text = command.slice(start, end)
    if (text.trim()) {
      segments.push({ text, prevOp, nextOp: op })
      prevOp = op
      return true
    }
    if (op === '\n') {
      if (!CONTINUATION_OPERATORS.has(prevOp)) {
        prevOp = '\n'
      }
      return true
    }
    return false
  }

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
      flushSegment(i, '\n')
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

    if (ch === '(' || ch === ')' || ch === '`') {
      return { ok: false }
    }

    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|' || ch === '&') {
      const prev = i > 0 ? command[i - 1] : ''
      const next = command[i + 1] ?? ''
      // Redirections `>&`, `<&`, `&>`, and `>|` are not command separators.
      if (
        (ch === '&' && (prev === '>' || prev === '<' || next === '>')) ||
        (ch === '|' && prev === '>')
      ) {
        atWordStart = false
        continue
      }
      if (ch === ';' && next === ';') {
        return { ok: false }
      }
      let op: PosixCommandOperator
      if (ch === '\n' || ch === '\r') {
        op = '\n'
        if (ch === '\r' && next === '\n') {
          i++
        }
      } else if (ch === ';') {
        op = ';'
      } else if (ch === '&') {
        op = next === '&' ? '&&' : '&'
        if (next === '&') {
          i++
        }
      } else {
        op = next === '|' ? '||' : '|'
        if (next === '|') {
          i++
        }
      }
      if (
        !flushSegment(
          i - (op === '&&' || op === '||' || (ch === '\r' && next === '\n') ? 1 : 0),
          op
        )
      ) {
        return { ok: false }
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
    segments.push({ text: tail, prevOp, nextOp: null })
  } else if (CONTINUATION_OPERATORS.has(prevOp)) {
    return { ok: false }
  }
  return { ok: true, segments }
}
