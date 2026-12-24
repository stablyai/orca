// One-pass tokenization for the resume guard’s limited shell syntax.
// Runs are capped to keep each step short; a longer word or blank run takes several.
const BLANKS = /[^\S\r\n]{1,65536}/y
// Unquoted text (preserving `\(` / `\)` / `\\` and stopping before `$(`, `<(`, `>(`) or a redirection.
const WORD_PIECE =
  /(?:\\(?:\\|[()$<>])|\$(?!\()|[^\s&|;"'<>()$\\]{1,1024}|\\(?![\\()$<>])){1,64}|[<>]&|&>|[<>](?!\()/y
const SEPARATOR = /&&|\|\||[$<>]\(|[&|;()]|\r\n|\r|\n/y
const GROUP_OPEN = new Set(['(', '$(', '<(', '>('])
const LINE_BREAKS = new Set(['\r\n', '\r', '\n'])
// POSIX `\`, PowerShell `` ` `` and cmd `^` before a line break continue the command.
const CONTINUATION_MARKS = new Set(['\\', '`', '^'])
const COMMAND_PREFIXES = new Set(['{', '}', '!'])

/** `index` counts the commands of a line in the order their first words appear. `nesting` marks an inner
 *  command whose words are plain text to sh and cmd, or whose output is only substituted.
 *  `substitution-end` marks a later command of a substituted group, closed by a `)` joined to its last word. */
export type ShellCommand = {
  words: string[]
  index: number
  nesting?: 'text' | 'substitution' | 'substitution-end'
}
type ShellToken =
  | { word: string; continuesLine: boolean; joined: boolean; quoted: boolean }
  | { separator: string; joined: boolean }

/** Bash and zsh read `(`, `{` and `!` as syntax only where a command, or one timed by `time`, starts. */
function startsCommand(words: readonly string[]): boolean {
  // Why not a regex: it would flatten a long joined word again at every parenthesis.
  return words.length <= 2 && words.every((earlier) => earlier === 'time' || earlier === '-p')
}

/** Split commands into unquoted words, each as it ends; a nested command leaves `()` in its outer command.
 *  Null marks a short step without a finished command, so the caller can bound or slice a long line. */
export function* shellCommands(text: string): Generator<ShellCommand | null> {
  let command: ShellCommand = { words: [], index: -1 }
  let started = 0
  let group: ShellCommand['nesting']
  const enclosing: { outer: ShellCommand; outerGroup: ShellCommand['nesting'] }[] = []
  let continuesLine = false
  const pushWord = (word: string, joined: boolean): void => {
    const { words } = command
    if (joined && words.length > 0) {
      words[words.length - 1] += word
      return
    }
    if (command.index < 0) {
      command.index = started++
    }
    words.push(word)
  }
  for (const token of shellTokens(text)) {
    if (!token) {
      yield null
      continue
    }
    if ('word' in token) {
      const isPrefix = COMMAND_PREFIXES.has(token.word) && startsCommand(command.words)
      if (token.quoted || token.joined || !isPrefix) {
        pushWord(token.word, token.joined)
      }
      continuesLine = token.continuesLine
      continue
    }
    const { separator, joined } = token
    let ended: ShellCommand | null = null
    if (continuesLine && LINE_BREAKS.has(separator)) {
      const continued = command.words.pop()!.slice(0, -1)
      if (continued) {
        command.words.push(continued)
      }
    } else if (separator === ')') {
      const closed = enclosing.pop()
      // In plain text the `)` belongs to the word: `see (cd /r && claude -c)` has no `-c`.
      if (!closed || (group === 'text' && !command.nesting)) {
        pushWord(separator, joined)
      }
      if (closed) {
        if (group === 'substitution' && joined) {
          command.nesting ??= 'substitution-end'
        }
        ended = command
        command = closed.outer
        group = closed.outerGroup
        if (command.words.length === 0) {
          pushWord('()', false)
        }
      }
    } else {
      if (GROUP_OPEN.has(separator)) {
        const opensCommand = startsCommand(command.words)
        if (separator !== '(' || command.words.length > 0) {
          pushWord(`${separator})`, joined)
        }
        enclosing.push({ outer: command, outerGroup: group })
        if (separator !== '(') {
          group = 'substitution'
        } else if (!opensCommand) {
          group = 'text'
        }
        command = { words: [], index: -1, nesting: group }
      } else {
        ended = command
        command = { words: [], index: -1 }
      }
    }
    continuesLine = false
    yield ended?.words.length ? ended : null
  }
  for (const unclosed of [...enclosing.map(({ outer }) => outer), command]) {
    yield unclosed.words.length > 0 ? unclosed : null
  }
}

/** Yields null after each part of a word, a run of blanks, and each escaped quote. */
function* shellTokens(text: string): Generator<ShellToken | null> {
  // Once a quote of a kind has no closing quote, no later one of that kind has either.
  const unclosedFrom = { '"': text.length, "'": text.length }
  const lastClose = text.lastIndexOf(')')
  let index = 0
  let joined = false
  let inComment = false
  while (index < text.length) {
    BLANKS.lastIndex = index
    if (BLANKS.test(text)) {
      index = BLANKS.lastIndex
      joined = false
      yield null
      continue
    }
    // A word joins unquoted text and quoted runs: `--session="a b"` is one word.
    const wordStart = index
    let word = ''
    let unquotedEnd = false
    let quoted = false
    inComment ||= !joined && text[index] === '#'
    while (index < text.length) {
      WORD_PIECE.lastIndex = index
      const quote = text[index]
      if (WORD_PIECE.test(text)) {
        word += text.slice(index, WORD_PIECE.lastIndex)
        index = WORD_PIECE.lastIndex
        unquotedEnd = true
      } else if (quote === '"' || quote === "'") {
        const close = index < unclosedFrom[quote] ? yield* closingQuote(text, index) : -1
        if (close === -1) {
          unclosedFrom[quote] = index
        }
        word += close === -1 ? quote : text.slice(index + 1, close)
        quoted = true
        unquotedEnd = false
        index = close === -1 ? index + 1 : close + 1
      } else {
        break
      }
      yield null
    }
    if (index > wordStart) {
      const continuesLine = unquotedEnd && endsWithContinuation(text, index)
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
      yield null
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

function* closingQuote(text: string, open: number): Generator<null, number> {
  const quote = text[open]!
  let at = text.indexOf(quote, open + 1)
  while (at !== -1) {
    if (quote !== '"' || trailingBackslashes(text, at) % 2 === 0) {
      return at
    }
    yield null
    at = text.indexOf(quote, at + 1)
  }
  return -1
}
