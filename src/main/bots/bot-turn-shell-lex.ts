// Shell lexing and command argument parsing helpers for resolving apply_patch working directories.
import { isAbsolute, resolve, win32 } from 'node:path'

export const APPLY_COMMAND = /apply_?patch/i
export type ShellSep = 'start' | ';' | '&&' | '||' | '|' | '&' | '(' | ')'
export type ShellCommand = { sep: ShellSep; words: string[] }

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/
const COMMAND_FIELDS = ['input', 'command', 'cmd', 'patch', 'arguments', 'script'] as const
const CD_FLAGS = new Set(['-L', '-P', '-e', '-n'])
export const ENV_ASSIGN = /^[A-Za-z_]\w*=/
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-S', '--split-string', '--argv0'])
const ENV_NO_VALUE_FLAGS = new Set(['-i', '--ignore-environment', '-0', '--null', '-v', '--debug'])
const CONTROL_OPEN = new Set(['if', 'case', 'for', 'while', 'until'])
const CONTROL_CLOSE = new Set(['fi', 'esac', 'done'])
const PREFIX_KEYWORDS = new Set(['!', 'then', 'else', 'elif', 'do'])

export const isWinPathContext = (folder: string): boolean =>
  process.platform === 'win32' || WINDOWS_PATH.test(folder)

export const isAbsoluteForContext = (folder: string, filePath: string): boolean =>
  isWinPathContext(folder) ? win32.isAbsolute(filePath) : isAbsolute(filePath)

export const resolveForContext = (folder: string, baseDir: string, filePath: string): string =>
  isWinPathContext(folder) ? win32.resolve(baseDir, filePath) : resolve(baseDir, filePath)

export const commandName = (word: string): string =>
  word
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()

export function parseInputRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof input !== 'string' || !input.trimStart().startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function shellCommandWordLists(input: unknown): string[][] {
  if (typeof input === 'string') {
    const parsed = parseInputRecord(input)
    return parsed ? shellCommandWordLists(parsed) : [[input]]
  }
  const rec = parseInputRecord(input)
  if (!rec) {
    return []
  }
  return COMMAND_FIELDS.flatMap((key) => {
    const val = rec[key]
    if (typeof val === 'string') {
      return [[val]]
    }
    if (Array.isArray(val)) {
      const words = val.filter((entry): entry is string => typeof entry === 'string')
      return words.length > 0 ? [words] : []
    }
    return []
  })
}

/** Splits a shell snippet into simple-command word lists with preceding list operators, ignoring unquoted `#` comments. */
export function splitShellCommands(
  snippet: string,
  literalBackslash: boolean
): {
  commands: ShellCommand[]
  unclosedQuote: "'" | '"' | null
  unclosedQuotedTail: string | null
} {
  const commands: ShellCommand[] = []
  let words: string[] = []
  let word = ''
  let quote: "'" | '"' | null = null
  let quoteStart = -1
  let nextSep: ShellSep = 'start'
  const flushWord = () => {
    if (word !== '') {
      words.push(word)
      word = ''
    }
  }
  const flushCommand = (sep: ShellSep) => {
    flushWord()
    if (words.length > 0) {
      commands.push({ sep: nextSep, words })
      words = []
      nextSep = sep
      return
    }
    if (sep !== ';' || (nextSep !== '&&' && nextSep !== '||' && nextSep !== '|')) {
      nextSep = sep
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
      flushCommand(';')
      while (i + 1 < snippet.length && snippet[i + 1] !== '\n') {
        i++
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
      quoteStart = i + 1
      word += ch
    } else if (ch === '&') {
      const isAnd = snippet[i + 1] === '&'
      if (isAnd) {
        i++
      }
      flushCommand(isAnd ? '&&' : '&')
    } else if (ch === '|') {
      const isOr = snippet[i + 1] === '|'
      if (isOr) {
        i++
      }
      flushCommand(isOr ? '||' : '|')
    } else if (ch === ';' || ch === '\n' || ch === '\r') {
      flushCommand(';')
    } else if (ch === '(' || ch === ')') {
      flushCommand(ch)
      commands.push({ sep: nextSep, words: [ch] })
      nextSep = ch
    } else if (/\s/.test(ch)) {
      flushWord()
    } else {
      word += ch
    }
  }
  if (quote !== null) {
    word = ''
    flushCommand(';')
    return { commands, unclosedQuote: quote, unclosedQuotedTail: snippet.slice(quoteStart) }
  }
  flushCommand(';')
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

export function resolveCdTarget(
  words: readonly string[],
  literalBackslash: boolean
): string | null {
  let ignoreOptions = false
  const targets: string[] = []
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    if (!ignoreOptions && arg === '--') {
      ignoreOptions = true
    } else if (!ignoreOptions && CD_FLAGS.has(arg)) {
      continue
    } else if (
      !ignoreOptions &&
      (arg.toLowerCase() === '-path' || arg.toLowerCase() === '-literalpath')
    ) {
      if (i + 1 < words.length) {
        targets.push(words[++i]!)
      }
    } else if (!arg.startsWith('<') && !arg.startsWith('>')) {
      targets.push(arg)
    }
  }
  return targets.length === 1 ? staticShellPath(targets[0]!, literalBackslash) : null
}

export function parseEnvCommand(
  folder: string,
  startDir: string | null,
  words: readonly string[],
  literalBackslash: boolean
): { dir: string | null; subcmd: string | null } {
  let current = startDir
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    if (arg === '--') {
      return { dir: current, subcmd: words[i + 1] ?? null }
    }
    const raw =
      arg === '-C' || arg === '--chdir'
        ? (words[++i] ?? '')
        : arg.startsWith('--chdir=')
          ? arg.slice('--chdir='.length)
          : arg.startsWith('-C') && arg.length > 2
            ? arg.slice(2)
            : null
    if (raw !== null) {
      const target = staticShellPath(raw, literalBackslash)
      if (!target) {
        return { dir: null, subcmd: null }
      }
      if (isAbsoluteForContext(folder, target)) {
        current = resolveForContext(folder, folder, target)
      } else if (current !== null) {
        current = resolveForContext(folder, current, target)
      }
    } else if (ENV_VALUE_FLAGS.has(arg)) {
      i++
    } else if (
      ENV_NO_VALUE_FLAGS.has(arg) ||
      ENV_ASSIGN.test(arg) ||
      arg.startsWith('--unset=') ||
      arg.startsWith('--argv0=') ||
      arg.startsWith('--split-string=')
    ) {
      continue
    } else if (arg.startsWith('-')) {
      if (arg.includes('C')) {
        return { dir: null, subcmd: null }
      }
    } else if (commandName(arg) !== 'env') {
      return { dir: current, subcmd: arg }
    }
  }
  return { dir: current, subcmd: null }
}

export const isApplyInvocation = (words: readonly string[], cmd: string): boolean =>
  APPLY_COMMAND.test(words[0]!) ||
  ((cmd === 'command' || cmd === 'exec') && words[1] !== undefined && APPLY_COMMAND.test(words[1]!))

export function stripShellControlPrefix(
  rawWords: readonly string[],
  controlDepth: number
): { words: string[]; controlDepth: number } {
  let start = 0
  let depth = controlDepth
  while (start < rawWords.length) {
    const token = rawWords[start]!
    const lower = token.toLowerCase()
    if (CONTROL_OPEN.has(lower)) {
      depth++
      start++
    } else if (CONTROL_CLOSE.has(lower)) {
      depth = Math.max(0, depth - 1)
      start++
    } else if (PREFIX_KEYWORDS.has(lower) || ENV_ASSIGN.test(token)) {
      start++
    } else {
      break
    }
  }
  return { words: start < rawWords.length ? rawWords.slice(start) : [], controlDepth: depth }
}
