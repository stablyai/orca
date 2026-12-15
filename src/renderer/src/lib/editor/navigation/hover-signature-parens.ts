export type SignatureParenState = {
  openParens: number
  seenParen: boolean
  quote: string | null
  blockComment: boolean
  escaped: boolean
}

export function scanSignatureLine(line: string, state: SignatureParenState): void {
  let idx = 0
  while (idx < line.length) {
    const ch = line[idx]
    const next = line[idx + 1]
    if (state.blockComment) {
      if (ch === '*' && next === '/') {
        state.blockComment = false
        idx += 2
      } else {
        idx += 1
      }
      continue
    }
    if (state.quote) {
      if (state.escaped) {
        state.escaped = false
      } else if (ch === '\\') {
        state.escaped = true
      } else if (ch === state.quote) {
        state.quote = null
      }
      idx += 1
      continue
    }
    if (ch === '/' && next === '/') {
      break
    }
    if (ch === '/' && next === '*') {
      state.blockComment = true
      idx += 2
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      state.quote = ch
    } else if (ch === '(') {
      state.openParens += 1
      state.seenParen = true
    } else if (ch === ')') {
      state.openParens = Math.max(0, state.openParens - 1)
    }
    idx += 1
  }
  if (state.quote !== '`') {
    state.quote = null
    state.escaped = false
  }
}
