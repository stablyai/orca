import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

// Scan only the active shell family; mixing files lets unused config override the real startup value.
export const ZSH_ENV_FILE = '.zshenv'
export const ZSH_AFTER_ENV_FILES = ['.zprofile', '.zshrc', '.zlogin']
// Orca login Bash sources the first available login file and does not force .bashrc.
export const BASH_LOGIN_FILES = ['.bash_profile', '.bash_login', '.profile']
// fish reads sorted conf.d snippets before config.fish for login and non-login shells.
export const FISH_SNIPPET_DIR = 'conf.d'
export const FISH_SNIPPET_SUFFIX = '.fish'
export const FISH_CONFIG_FILE = 'config.fish'

// `parameter` also reads unexported assignments, which zsh still uses for its own startup (ZDOTDIR).
export type StartupFileSyntax = 'export' | 'parameter' | 'fish-set'

type ShellStartupFiles = {
  paths: readonly string[]
  syntax: StartupFileSyntax
}

/** Values that later startup lines can expand: `null` is known to be unset, `undefined` is uncertain.
 * A variable without an entry may still come from a file this parser doesn't read. */
type StartupVariables = Map<string, string | null | undefined>

export function startupVariables(home: string, configHome: string | undefined): StartupVariables {
  return new Map([
    ['HOME', home],
    ['XDG_CONFIG_HOME', configHome ?? null]
  ])
}

const SHELL_ASSIGNMENT = /^(export\s+)?([A-Za-z_]\w*)=(.+)$/
const FISH_ASSIGNMENT = /^set\s+((?:-{1,2}[A-Za-z][\w-]*\s+)+)([A-Za-z_]\w*)\s+(.+)$/
// `${NAME:-word}` keeps NAME's known value; it is `word` in NAME's own assignment or when NAME is known to be unset.
const WHOLE_DEFAULT = /^("?)\$\{([A-Za-z_]\w*)(:?)[-=]((?:\$\{\w+\}|[^{}])*)\}\1$/

const HEREDOC_START = /^.*(?<!<)<<-?\s*['"\\]?([A-Za-z_]\w*)/
// A single `|` or `&` runs the assignments before it in a subshell.
const RUNS_IN_SUBSHELL = /(?<![|&])(?:\|&?|&)(?![|&])/

// Repeated `X=$X$X` lines would otherwise double a value without limit.
const MAX_KNOWN_VALUE_LENGTH = 4096

/** Updates `lastValues` with the last value assigned to each of `names`, and `variables` with what later lines can expand. */
export function parseAssignedValues(
  content: string,
  names: ReadonlySet<string>,
  syntax: StartupFileSyntax,
  variables: StartupVariables,
  lastValues: Map<string, string>
): void {
  const assignment = syntax === 'fish-set' ? FISH_ASSIGNMENT : SHELL_ASSIGNMENT
  const openBlocks: string[] = []
  let continuesLine = false
  let heredocEnd: string | undefined

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTrailingComment(rawLine.trim())
    // A function body or a branch may not run; an indented line usually sits in one.
    const mayNotRun =
      openBlocks.length > 0 || continuesLine || heredocEnd !== undefined || /^\s/.test(rawLine)
    continuesLine = line.endsWith('\\')
    if (heredocEnd === undefined) {
      trackBlocks(line, syntax, openBlocks)
      heredocEnd = HEREDOC_START.exec(line)?.[1]
    } else if (line === heredocEnd) {
      heredocEnd = undefined
    }
    const [, prefix, assigned = '', rawValue = ''] = assignment.exec(line) ?? []
    const leading = syntax === 'fish-set' ? undefined : leadingShellWord(rawValue)
    const value = leading?.word ?? rawValue
    // Why: a bare `NAME=a b` runs `b` with NAME set for that command only; it never sets the shell parameter.
    const prefixesCommand = leading !== undefined && /^[ \t]+[^ \t;&|]/.test(leading.rest)
    const assigns =
      syntax === 'fish-set'
        ? fishFlagsExport(prefix ?? '')
        : Boolean(prefix) || (!prefixesCommand && isSingleShellWord(value))
    if (!assigned || !assigns) {
      markUncertain(line, variables)
      continue
    }

    const whole = syntax === 'fish-set' ? null : WHOLE_DEFAULT.exec(value)
    const isOwnDefault = names.has(assigned) && whole?.[2] === assigned
    const certain = expandValue(value, whole, false, variables, syntax)
    // Why: an own default is a guess after a sourced file, so later lines must not expand it.
    const expanded = isOwnDefault
      ? (lastValues.get(assigned) ?? expandValue(value, whole, true, variables, syntax))
      : certain
    if (expanded.length > 0 && names.has(assigned) && (prefix || syntax === 'parameter')) {
      lastValues.set(assigned, expanded)
    }
    // A value that isn't one word may hide further commands, e.g. `export A=$(b c); source d`.
    if (
      mayNotRun ||
      certain.length === 0 ||
      !isSingleShellWord(value) ||
      RUNS_IN_SUBSHELL.test(leading?.rest ?? '')
    ) {
      markUncertain(line, variables)
    } else {
      setVariable(variables, assigned, certain)
      markUncertain(leading?.rest ?? '', variables)
    }
  }
}

const GROUP_CLOSERS: [string, string][] = [
  ['{', '}'],
  ['(', ')']
]
const SHELL_BLOCK_CLOSERS = new Map([
  ...GROUP_CLOSERS,
  ['if', 'fi'],
  ['case', 'esac'],
  ['do', 'done'],
  ['foreach', 'end']
])
const FISH_BLOCK_CLOSERS = new Map([
  ...GROUP_CLOSERS,
  ...['if', 'for', 'while', 'function', 'begin', 'switch'].map((word): [string, string] => [
    word,
    'end'
  ])
])
const BLOCK_HINT =
  /[(){}]|\b(?:if|fi|case|esac|do|done|for|foreach|while|function|begin|switch|end)\b/
const QUOTED_TEXT = /\\.|'[^']*'?|"(?:[^"\\]|\\.)*"?/g
const BLOCK_TOKEN = /[;&|]+|[()]|[^\s;&|()<>]+/g
const BEFORE_SHELL_COMMAND = /^(?:[;&|(){!]+|if|then|elif|else|do|while|until|time)$/
const BEFORE_FISH_COMMAND = /^(?:[;&|(){!]+|if|while|begin|not|and|or)$/

/** Updates the closers that open blocks still wait for; an unclosed one only makes later lines uncertain. */
function trackBlocks(line: string, syntax: StartupFileSyntax, openBlocks: string[]): void {
  if (!BLOCK_HINT.test(line)) {
    return
  }
  const isFish = syntax === 'fish-set'
  const closers = isFish ? FISH_BLOCK_CLOSERS : SHELL_BLOCK_CLOSERS
  const beforeCommand = isFish ? BEFORE_FISH_COMMAND : BEFORE_SHELL_COMMAND
  let startsCommand = true
  for (const [token] of line.replace(QUOTED_TEXT, '_').matchAll(BLOCK_TOKEN)) {
    // Keywords count only where a command starts (`echo done` closes nothing); braces count anywhere.
    if (startsCommand || /^[(){}]$/.test(token)) {
      const closer = closers.get(token)
      if (closer) {
        openBlocks.push(closer)
      } else if (token === openBlocks.at(-1)) {
        openBlocks.pop()
      }
    }
    startsCommand = beforeCommand.test(token)
  }
}

// HOME stays the session's: it also decides which files are read.
function setVariable(variables: StartupVariables, name: string, value: string | undefined): void {
  if (name !== 'HOME') {
    variables.set(name, value && value.length > MAX_KNOWN_VALUE_LENGTH ? undefined : value)
  }
}

const RUNS_UNREAD_CODE = /(?:^|[\s;&|(){}\\'"`])(?:source\b|eval\b|\.\s)/

/** Forgets each variable that a line may change in a way this parser can't follow; sourced or evaluated code may change any. */
function markUncertain(line: string, variables: StartupVariables): void {
  if (RUNS_UNREAD_CODE.test(line)) {
    const home = variables.get('HOME')
    variables.clear()
    variables.set('HOME', home)
    return
  }
  const changesByName = /\b(?:unset|set|read|for|printf)\b/.test(line)
  if (!changesByName && !line.includes('=')) {
    return
  }
  const names = changesByName ? /(?<![\w$-])[A-Za-z_]\w*/g : /(?<![\w$-])[A-Za-z_]\w*(?=[+:]*=)/g
  for (const [name] of line.matchAll(names)) {
    setVariable(variables, name, undefined)
  }
}

/** `:-` also replaces an empty value; `-` only an unset one. */
function usesDefault(known: string | null | undefined, colon: string | undefined): boolean {
  return known === null || (known === '' && colon === ':')
}

function expandValue(
  value: string,
  whole: RegExpExecArray | null,
  isOwnDefault: boolean,
  variables: StartupVariables,
  syntax: StartupFileSyntax
): string {
  const [, quote, name = '', colon, word = ''] = whole ?? []
  const known = variables.get(name)
  const takesWord = usesDefault(known, colon)
  if (typeof known === 'string' && !takesWord) {
    return known
  }
  // Its own default is `word` even for an uncertain variable: there only certain assignments count.
  if (!whole || (!takesWord && !isOwnDefault)) {
    return expandShellWord(value, variables, syntax)
  }
  return quote
    ? expandDoubleQuoted(word, variables, syntax)
    : expandShellWord(word, variables, syntax)
}

// Only exported fish assignments reach child processes.
function fishFlagsExport(flags: string): boolean {
  return flags
    .trim()
    .split(/\s+/)
    .some((flag) =>
      flag.startsWith('--') ? flag === '--export' : /^-[A-Za-z]*x[A-Za-z]*$/.test(flag)
    )
}

function readStartupFile(path: string): string | null {
  if (!existsSync(path)) {
    return null
  }
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function shellStartupFiles(
  home: string,
  shell: string | undefined,
  configHome: string | undefined
): ShellStartupFiles {
  if (!shell) {
    // Match Orca's /bin/zsh fallback when SHELL is unset.
    return { paths: zshStartupFilePaths(home, configHome), syntax: 'export' }
  }

  const name = posix.basename(shell).toLowerCase()
  if (name === 'zsh') {
    return { paths: zshStartupFilePaths(home, configHome), syntax: 'export' }
  }
  if (name === 'bash') {
    return {
      paths: BASH_LOGIN_FILES.map((file) => posix.join(home, file)),
      syntax: 'export'
    }
  }
  if (name === 'fish') {
    return {
      paths: fishStartupFilePaths(home, configHome),
      syntax: 'fish-set'
    }
  }
  // Unsupported explicit shells do not read Orca's Bash/zsh/fish startup files.
  return { paths: [], syntax: 'export' }
}

function fishStartupFilePaths(home: string, configHome: string | undefined): readonly string[] {
  const fishDir = posix.join(configHome?.trim() || posix.join(home, '.config'), 'fish')
  return [
    ...fishSnippetPaths(posix.join(fishDir, FISH_SNIPPET_DIR)),
    posix.join(fishDir, FISH_CONFIG_FILE)
  ]
}

function fishSnippetPaths(snippetDir: string): readonly string[] {
  try {
    return readdirSync(snippetDir)
      .filter((entry) => entry.endsWith(FISH_SNIPPET_SUFFIX))
      .sort()
      .map((entry) => posix.join(snippetDir, entry))
  } catch {
    return []
  }
}

function zshStartupFilePaths(home: string, configHome: string | undefined): readonly string[] {
  const zshEnvPath = posix.join(home, ZSH_ENV_FILE)
  const zshEnv = readStartupFile(zshEnvPath)
  const zshDir = zshDirFromEnvFile(zshEnv, home, configHome)
  return [zshEnvPath, ...ZSH_AFTER_ENV_FILES.map((file) => posix.join(zshDir, file))]
}

/** .zshenv can redirect later startup files through ZDOTDIR, exported or not. */
export function zshDirFromEnvFile(
  zshEnv: string | null,
  home: string,
  configHome: string | undefined
): string {
  const lastValues = new Map<string, string>()
  const variables = startupVariables(home, configHome)
  parseAssignedValues(zshEnv ?? '', new Set(['ZDOTDIR']), 'parameter', variables, lastValues)
  return lastValues.get('ZDOTDIR') ?? home
}

// Unterminated escapes/quotes and unquoted whitespace fall back to whole-value unquoting.
const SHELL_WORD_SEGMENT = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^'"\s\\]+/gy
// Unquoted `\x` is literal `x`; inside double quotes `\` escapes only `$`, `` ` ``, `"` and `\`.
// Expand in one pass so an escaped `\$HOME` or `\~` never turns back into an expandable one.
// Only whole values and default words keep expanding a leading `~` inside double quotes.
// Every token has the same groups: braced name, `:` of its default, default word, bare name, escaped character.
const VARIABLE = String.raw`\$\{(\w+)(?:(:?)[-=]((?:\$\{\w+\}|[^{}])*))?\}|\$(\w+)`
const DOUBLE_QUOTED_SEGMENT_TOKEN = new RegExp(`${VARIABLE}|\\\\([$\`"\\\\])`, 'g')
const DOUBLE_QUOTED_TOKEN = new RegExp(`${DOUBLE_QUOTED_SEGMENT_TOKEN.source}|"|^~(?=$|/)`, 'g')
const UNQUOTED_SEGMENT_TOKEN = new RegExp(`${VARIABLE}|\\\\([\\s\\S])`, 'g')
const UNQUOTED_TOKEN = new RegExp(`${UNQUOTED_SEGMENT_TOKEN.source}|^~(?=$|/)`, 'g')

function isSingleShellWord(value: string): boolean {
  return (value.match(SHELL_WORD_SEGMENT) ?? []).join('') === value
}

function countChar(text: string, char: string): number {
  return text.split(char).length - 1
}

/**
 * An assigned value ends at an unquoted blank (space/tab) or control operator (`;` `&` `|`):
 * `export A=x;`, `A=x;` and `export A=x B=y` all set A to `x`. Returns the word and the text after
 * it, or undefined where that can't be read simply (an open quote, a trailing `\`, a `${...}` split
 * by a space) so the caller keeps the whole value as before.
 */
function leadingShellWord(value: string): { word: string; rest: string } | undefined {
  const segment = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^'" \t\\;&|]+/y
  let end = 0
  while (segment.exec(value) !== null) {
    end = segment.lastIndex
  }
  const word = value.slice(0, end)
  const rest = value.slice(end)
  if (
    word === '' ||
    !/^[ \t;&|]/.test(rest) ||
    countChar(word, '{') !== countChar(word, '}') ||
    countChar(word, '(') !== countChar(word, ')') ||
    countChar(word, '`') % 2 === 1
  ) {
    return undefined
  }
  return { word, rest }
}

function expandShellWord(
  value: string,
  variables: StartupVariables,
  syntax: StartupFileSyntax
): string {
  const trimmed = value.trim()
  const segments = trimmed.match(SHELL_WORD_SEGMENT) ?? []
  if (segments.length < 2 || segments.join('') !== trimmed) {
    const { text, quoted } = unquoteShellValue(trimmed)
    // Single quotes preserve variables and tilde literally.
    if (quoted === "'") {
      return text
    }
    return quoted === '"'
      ? expandDoubleQuoted(text, variables, syntax)
      : expandTokens(text, variables, UNQUOTED_TOKEN)
  }
  // Adjacent quoted and bare parts form one word, e.g. "$HOME"/.config.
  return segments
    .map((segment, index) => {
      if (segment.startsWith("'")) {
        return segment.slice(1, -1)
      }
      if (segment.startsWith('"')) {
        const text = segment.slice(1, -1)
        return expandDoubleQuoted(text, variables, syntax, DOUBLE_QUOTED_SEGMENT_TOKEN)
      }
      if (segment.startsWith('\\')) {
        return segment.slice(1)
      }
      // Tilde expands only at the start of an unquoted word.
      return expandTokens(segment, variables, index === 0 ? UNQUOTED_TOKEN : UNQUOTED_SEGMENT_TOKEN)
    })
    .join('')
}

function expandDoubleQuoted(
  text: string,
  variables: StartupVariables,
  syntax: StartupFileSyntax,
  token = DOUBLE_QUOTED_TOKEN
): string {
  // Fish keeps the backslash of "\`".
  return expandTokens(text, variables, token, syntax === 'fish-set' ? '\\`' : undefined)
}

function expandTokens(
  text: string,
  variables: StartupVariables,
  token: RegExp,
  keptEscape?: string
): string {
  return text.replace(
    token,
    (match, braced?: string, colon?: string, word?: string, bare?: string, escaped?: string) => {
      // Quotes nested in "${NAME:-"word"}" are removed.
      if (match === '"') {
        return ''
      }
      if (match === '~') {
        return variables.get('HOME') ?? match
      }
      if (escaped !== undefined) {
        return match === keptEscape ? match : escaped
      }
      const name = braced ?? bare ?? ''
      const known = variables.get(name)
      const takesWord = word !== undefined && usesDefault(known, colon)
      if (typeof known === 'string' && !takesWord) {
        return known
      }
      if (word === undefined) {
        return match
      }
      // Only a variable known to be unset takes its default; any other stays written, with its default word expanded.
      return takesWord
        ? expandTokens(word, variables, token, keptEscape)
        : `\${${expandTokens(match.slice(2), variables, token, keptEscape)}`
    }
  )
}

function unquoteShellValue(value: string): { text: string; quoted: '"' | "'" | null } {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return { text: trimmed.slice(1, -1), quoted: '"' }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return { text: trimmed.slice(1, -1), quoted: "'" }
    }
  }
  return { text: trimmed, quoted: null }
}

export function stripTrailingComment(value: string): string {
  // Preserve quoted hashes and hashes within words; only unquoted word-boundary # starts a comment.
  if (!value.includes('#')) {
    return value
  }
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble
    } else if (ch === '#' && !inSingle && !inDouble) {
      const prev = value[i - 1]
      if (prev === undefined || prev === ' ' || prev === '\t') {
        return value.slice(0, i).trimEnd()
      }
    }
  }
  return value
}

export const SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES = 256
const cache = new Map<string, string | undefined>()

/** Discover exported overlay sources before GUI-launched Orca's PTY rc files overwrite the overlay.
 * Static hint only: active-shell startup order, last assignment wins; no conditionals or sourcing; expands tilde, variables that earlier top-level lines assign (until a line sources or evals other code), and ${NAME:-word} in NAME's own assignment or when NAME is known to be unset.
 * fish universal values require a config assignment; Windows defaults read nothing (Git Bash/PowerShell use separate probes).
 * Bounded memoization keys by name, home, shell and configHome. */
export function readShellStartupEnvVar(
  name: string,
  home = process.env.HOME,
  shell = process.env.SHELL,
  configHome = process.env.XDG_CONFIG_HOME
): string | undefined {
  return process.platform === 'win32'
    ? undefined
    : readStartupFilesEnvVar(name, home, shell, configHome)
}

/** The same probe over bash login files, for a Windows pane running Git Bash. */
export function readBashStartupEnvVar(
  name: string,
  home: string,
  configHome: string | undefined
): string | undefined {
  return readStartupFilesEnvVar(name, home, 'bash', configHome)
}

function readStartupFilesEnvVar(
  name: string,
  home: string | undefined,
  shell: string | undefined,
  configHome: string | undefined
): string | undefined {
  if (!home) {
    return undefined
  }
  // Only a valid shell name can be assigned.
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return undefined
  }

  const cacheKey = `${name}\0${home}\0${shell ?? ''}\0${configHome ?? '\0'}`
  const cached = cache.get(cacheKey)
  if (cache.has(cacheKey)) {
    // Keep frequently used homes warm when historical homes churn.
    cache.delete(cacheKey)
    cache.set(cacheKey, cached)
    return cached
  }

  const lastValues = new Map<string, string>()
  const { paths, syntax } = shellStartupFiles(home, shell, configHome)
  const contents = paths.map(readStartupFile).filter((content) => content !== null)
  if (contents.some((content) => content.includes(name))) {
    const variables = startupVariables(home, configHome)
    const names = new Set([name])
    for (const content of contents) {
      parseAssignedValues(content, names, syntax, variables, lastValues)
    }
  }

  const lastMatch = lastValues.get(name)
  cache.set(cacheKey, lastMatch)
  while (cache.size > SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next()
    if (oldest.done) {
      break
    }
    cache.delete(oldest.value)
  }
  return lastMatch
}

export type ShellStartupEnvSource = {
  HOME?: string | undefined
  SHELL?: string | undefined
  XDG_CONFIG_HOME?: string | undefined
}

/** Include session XDG_CONFIG_HOME with HOME/SHELL so local and relay probes inspect the same fish config. */
export function readSessionShellStartupEnvVar(
  name: string,
  sessionEnv: ShellStartupEnvSource | undefined,
  shellOverride?: string
): string | undefined {
  return readShellStartupEnvVar(
    name,
    sessionEnv?.HOME ?? process.env.HOME,
    shellOverride ?? sessionEnv?.SHELL ?? process.env.SHELL,
    sessionEnv?.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME
  )
}

export function __resetShellStartupEnvCache(): void {
  cache.clear()
}
