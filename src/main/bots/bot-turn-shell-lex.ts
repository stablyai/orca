// Shell lexing helpers for resolving static paths and directory changes before apply_patch.
export const APPLY_COMMAND = /apply_?patch/i

/** Splits a shell snippet into simple-command word lists, ignoring unquoted `#` comments and tracking `(` / `)`. */
export function splitShellCommands(
  snippet: string,
  literalBackslash: boolean
): {
  commands: string[][]
  unclosedQuote: "'" | '"' | null
  unclosedQuotedTail: string | null
} {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let quote: "'" | '"' | null = null
  let quoteStart = -1
  const flushWord = () => {
    if (word !== '') {
      words.push(word)
      word = ''
    }
  }
  const flushCommand = () => {
    flushWord()
    if (words.length > 0) {
      commands.push(words)
      words = []
    }
  }
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i]!
    if (quote) {
      if (!literalBackslash && quote === '"' && ch === '\\' && i + 1 < snippet.length) {
        word += ch + snippet[++i]!
      } else {
        if (ch === quote) {
          quote = null
        }
        word += ch
      }
      continue
    }
    if (!literalBackslash && ch === '\\' && i + 1 < snippet.length) {
      word += ch + snippet[++i]!
    } else if (ch === '#' && word === '') {
      flushCommand()
      while (i + 1 < snippet.length && snippet[i + 1] !== '\n') {
        i++
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
      quoteStart = i + 1
      word += ch
    } else if (ch === ';' || ch === '\n' || ch === '\r' || ch === '|' || ch === '&') {
      flushCommand()
    } else if (ch === '(' || ch === ')') {
      flushCommand()
      commands.push([ch])
    } else if (/\s/.test(ch)) {
      flushWord()
    } else {
      word += ch
    }
  }
  if (quote !== null) {
    word = ''
    flushCommand()
    return { commands, unclosedQuote: quote, unclosedQuotedTail: snippet.slice(quoteStart) }
  }
  flushCommand()
  return { commands, unclosedQuote: null, unclosedQuotedTail: null }
}

/** Unquotes a static shell path token; returns null for variables, globs, tilde, or `-`. */
export function staticShellPath(token: string, literalBackslash: boolean): string | null {
  if (!token || token === '-') {
    return null
  }
  let out = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        out += ch
      }
    } else if (quote === '"') {
      if (!literalBackslash && ch === '\\' && i + 1 < token.length) {
        const next = token[++i]!
        out += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`
      } else if (ch === '"') {
        quote = null
      } else if (ch === '$' || ch === '`') {
        return null
      } else {
        out += ch
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (!literalBackslash && ch === '\\' && i + 1 < token.length) {
      out += token[++i]!
    } else if (/[~$`*?[\]{}]/.test(ch)) {
      return null
    } else {
      out += ch
    }
  }
  return quote === null && out !== '' ? out : null
}

/** Extracts the pipeline suffix feeding an envelope into its own `| ... apply_patch` stage. */
export function pipedApplySegment(
  afterEnd: string,
  openQuote: "'" | '"' | null,
  literalBackslash: boolean
): string | null {
  let i = 0
  if (openQuote) {
    for (; i < afterEnd.length; i++) {
      const ch = afterEnd[i]!
      if (!literalBackslash && openQuote === '"' && ch === '\\' && i + 1 < afterEnd.length) {
        i++
      } else if (ch === openQuote) {
        i++
        break
      }
    }
  }
  let quote: "'" | '"' | null = null
  let pipeStart = -1
  for (; i < afterEnd.length; i++) {
    const ch = afterEnd[i]!
    if (quote) {
      if (!literalBackslash && quote === '"' && ch === '\\' && i + 1 < afterEnd.length) {
        i++
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (!literalBackslash && ch === '\\' && i + 1 < afterEnd.length) {
      i++
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === '|') {
      if (afterEnd[i + 1] === '|') {
        break
      }
      if (pipeStart === -1) {
        pipeStart = i + 1
      }
    } else if (ch === ';' || ch === '\n' || ch === '\r' || ch === '&' || ch === ')' || ch === '#') {
      if (pipeStart !== -1 && ch === '\n' && afterEnd.slice(pipeStart, i).trim() === '') {
        continue
      }
      break
    }
  }
  if (pipeStart === -1) {
    return null
  }
  const piped = afterEnd.slice(pipeStart, i)
  return APPLY_COMMAND.test(piped) ? piped : null
}
