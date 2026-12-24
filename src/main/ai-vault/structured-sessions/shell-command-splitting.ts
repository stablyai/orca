// One-pass tokenization for the resume guard’s limited shell syntax.
const BLANKS = /[^\S\r\n]+/y
// Unquoted text (preserving `\(` / `\)` / `\\` and stopping before `$(`, `<(`, `>(`) or a redirection.
const WORD_PIECE =
  /(?:\\(?:\\|[()$<>])|\$(?!\()|[^\s&|;"'<>()$\\]+|\\(?![\\()$<>]))+|[<>]&|&>|[<>](?!\()/y
const SEPARATOR = /&&|\|\||[$<>]\(|[&|;()]|\r\n|\r|\n/y
const GROUP_OPEN = new Set(['(', '$(', '<(', '>('])
const LINE_BREAKS = new Set(['\r\n', '\r', '\n'])
// POSIX `\`, PowerShell `` ` `` and cmd `^` before a line break continue the command.
const CONTINUATION_MARKS = new Set(['\\', '`', '^'])
const COMMAND_PREFIXES = new Set(['{', '}', '!'])

// Splitting runs on the main thread. Only an unquoted wall of text nears this; a long quoted prompt is one part.
const MAX_PARTS = 50_000

type PartsLeft = { count: number }
type ShellToken =
  | { word: string; continuesLine: boolean; joined: boolean; quoted: boolean }
  | { separator: string; joined: boolean }

function pushWord(words: string[], text: string, joined: boolean): void {
  if (joined && words.length > 0) {
    words[words.length - 1] += text
  } else {
    words.push(text)
  }
}

/** Bash and zsh read `{` and `!` as syntax only where a command, or one timed by `time`, starts. */
function isCommandPrefix(words: readonly string[], word: string): boolean {
  return (
    COMMAND_PREFIXES.has(word) &&
    words.length <= 2 &&
    words.every((earlier) => /^(?:time|-p)$/.test(earlier))
  )
}

/** Split commands into unquoted words, in start order; a nested command leaves `()` in its outer command.
 *  Null when the line has too many parts to split, so nothing is known about it. */
export function shellCommands(text: string): string[][] | null {
  const left: PartsLeft = { count: MAX_PARTS }
  let words: string[] = []
  const commands = [words]
  const enclosing: string[][] = []
  let continuesLine = false
  for (const token of shellTokens(text, left)) {
    if ('word' in token) {
      if (token.quoted || token.joined || !isCommandPrefix(words, token.word)) {
        pushWord(words, token.word, token.joined)
      }
      continuesLine = token.continuesLine
      continue
    }
    const { separator, joined } = token
    if (continuesLine && LINE_BREAKS.has(separator)) {
      const continued = words.pop()!.slice(0, -1)
      if (continued) {
        words.push(continued)
      }
    } else if (separator === ')') {
      const outer = enclosing.pop()
      if (outer) {
        words = outer
      } else {
        pushWord(words, separator, joined)
      }
    } else {
      if (GROUP_OPEN.has(separator)) {
        if (separator !== '(' || words.length > 0) {
          pushWord(words, `${separator})`, joined)
        }
        enclosing.push(words)
      }
      words = []
      commands.push(words)
    }
    continuesLine = false
  }
  return left.count < 0 ? null : commands.filter((command) => command.length > 0)
}

function* shellTokens(text: string, left: PartsLeft): Generator<ShellToken> {
  // Once a quote of a kind has no closing quote, no later one of that kind has either.
  const unclosedFrom = { '"': text.length, "'": text.length }
  const lastClose = text.lastIndexOf(')')
  let index = 0
  let joined = false
  let inComment = false
  while (index < text.length && left.count-- > 0) {
    BLANKS.lastIndex = index
    if (BLANKS.test(text)) {
      index = BLANKS.lastIndex
      joined = false
      continue
    }
    // A word joins unquoted text and quoted runs: `--session="a b"` is one word.
    const pieces: string[] = []
    let continuesLine = false
    let quoted = false
    inComment ||= !joined && text[index] === '#'
    while (index < text.length && left.count-- > 0) {
      WORD_PIECE.lastIndex = index
      const quote = text[index]
      if (WORD_PIECE.test(text)) {
        pieces.push(text.slice(index, WORD_PIECE.lastIndex))
        index = WORD_PIECE.lastIndex
        continuesLine = endsWithContinuation(text, index)
      } else if (quote === '"' || quote === "'") {
        const close = index < unclosedFrom[quote] ? closingQuote(text, index, left) : -1
        if (close === -1) {
          unclosedFrom[quote] = index
        }
        pieces.push(close === -1 ? quote : text.slice(index + 1, close))
        quoted = true
        continuesLine = false
        index = close === -1 ? index + 1 : close + 1
      } else {
        break
      }
    }
    if (left.count < 0) {
      return
    }
    if (pieces.length > 0) {
      const word = pieces.length === 1 ? pieces[0]! : pieces.join('')
      yield { word, continuesLine, joined, quoted }
      joined = true
      continue
    }
    SEPARATOR.lastIndex = index
    const separator = SEPARATOR.exec(text)![0]
    index += separator.length
    // zsh and cmd pass on what follows `#`, so a comment only makes its parentheses plain text.
    // cmd also passes on a lone `(`.
    if ((inComment && /[()]/.test(separator)) || (separator === '(' && index > lastClose)) {
      yield { word: separator, continuesLine: false, joined, quoted: false }
      joined = true
      continue
    }
    yield { separator, joined }
    joined = separator === ')'
    inComment &&= !LINE_BREAKS.has(separator)
  }
}

function trailingBackslashes(text: string, end: number): number {
  let count = 0
  while (text[end - 1 - count] === '\\') {
    count += 1
  }
  return count
}

function endsWithContinuation(text: string, end: number): boolean {
  const last = text[end - 1]!
  return last === '\\' ? trailingBackslashes(text, end) % 2 === 1 : CONTINUATION_MARKS.has(last)
}

function closingQuote(text: string, open: number, left: PartsLeft): number {
  const quote = text[open]!
  let at = text.indexOf(quote, open + 1)
  while (at !== -1 && left.count-- > 0) {
    if (quote !== '"' || trailingBackslashes(text, at) % 2 === 0) {
      return at
    }
    at = text.indexOf(quote, at + 1)
  }
  return -1
}
