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
      // Unescaped backticks inside double quotes execute command substitutions in POSIX shells.
      if (ch === '`' && quote === '"') {
        return { ok: false }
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

/** Mark every segment inside a POSIX asynchronous AND-OR list (`a && b || c &`), which executes in a subshell. */
export function computeAsyncListMask(segments: readonly PosixCommandSegment[]): boolean[] {
  const mask = Array.from({ length: segments.length }, () => false)
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].nextOp !== '&') {
      continue
    }
    mask[i] = true
    for (let j = i; j > 0; j--) {
      const prevOp = segments[j].prevOp
      if (prevOp !== '&&' && prevOp !== '||' && prevOp !== '|') {
        break
      }
      mask[j - 1] = true
    }
  }
  return mask
}

export function parseStaticPosixCdDir(
  rest: readonly string[],
  spans: readonly { divergesFromShell: boolean }[],
  expands: (value: string) => boolean
): { ok: true; dir: string } | { ok: false } {
  let cursor = 1
  while (cursor < rest.length && rest[cursor].startsWith('-') && rest[cursor] !== '-') {
    const flag = rest[cursor]
    cursor++
    if (flag === '--') {
      break
    }
    if (flag !== '-L' && flag !== '-P') {
      return { ok: false }
    }
  }
  if (cursor !== rest.length - 1) {
    return { ok: false }
  }
  const dir = rest[cursor]
  if (
    !dir ||
    dir === '-' ||
    dir.startsWith('~') ||
    spans[cursor]?.divergesFromShell ||
    expands(dir)
  ) {
    return { ok: false }
  }
  return { ok: true, dir }
}
