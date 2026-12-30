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

/** Values that later startup lines can expand; `undefined` marks a variable whose value is uncertain. */
type StartupVariables = Map<string, string | undefined>

export function startupVariables(home: string, configHome: string | undefined): StartupVariables {
  const variables: StartupVariables = new Map([['HOME', home]])
  if (configHome) {
    variables.set('XDG_CONFIG_HOME', configHome)
  }
  return variables
}

const SHELL_ASSIGNMENT = /^(export\s+)?([A-Za-z_]\w*)=(.+)$/
const FISH_ASSIGNMENT = /^set\s+((?:-{1,2}[A-Za-z][\w-]*\s+)+)([A-Za-z_]\w*)\s+(.+)$/
// `${NAME:-word}` keeps NAME's known value; otherwise NAME is assumed unset before startup, so it is `word`.
const WHOLE_DEFAULT = /^("?)\$\{([A-Za-z_]\w*):?[-=]((?:\$\{\w+\}|[^{}])*)\}\1$/

// Repeated `X=$X$X` lines would otherwise double a value without limit.
const MAX_KNOWN_VALUE_LENGTH = 4096

/** Returns the last value assigned to `name`, or `previous`, and records what later lines can expand. */
export function parseAssignedValue(
  content: string,
  name: string,
  syntax: StartupFileSyntax,
  variables: StartupVariables,
  previous?: string
): string | undefined {
  const assignment = syntax === 'fish-set' ? FISH_ASSIGNMENT : SHELL_ASSIGNMENT
  const openBlocks: string[] = []
  let lastMatch = previous

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripTrailingComment(rawLine.trim())
    // A function body or a branch may not run; an indented line usually sits in one.
    const mayNotRun = openBlocks.length > 0 || /^\s/.test(rawLine)
    trackBlocks(line, syntax, openBlocks)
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
    const isOwnDefault = assigned === name && whole?.[2] === name
    const expanded =
      (isOwnDefault ? lastMatch : undefined) ??
      expandValue(value, whole, isOwnDefault, variables, syntax)
    if (expanded.length > 0 && assigned === name && (prefix || syntax === 'parameter')) {
      lastMatch = expanded
    }
    if (mayNotRun || expanded.length === 0) {
      markUncertain(line, variables)
    } else {
      setVariable(variables, assigned, expanded)
      markUncertain(leading?.rest ?? '', variables)
    }
  }

  return lastMatch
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

/** Forgets the value of each variable that a line may change in a way this parser can't follow. */
function markUncertain(line: string, variables: StartupVariables): void {
  const changesByName = /\b(?:unset|set)\b/.test(line)
  if (!changesByName && !line.includes('=')) {
    return
  }
  const names = changesByName ? /(?<![\w$-])[A-Za-z_]\w*/g : /(?<![\w$-])[A-Za-z_]\w*(?=\+?=)/g
  for (const [name] of line.matchAll(names)) {
    setVariable(variables, name, undefined)
  }
}

function expandValue(
  value: string,
  whole: RegExpExecArray | null,
  isOwnDefault: boolean,
  variables: StartupVariables,
  syntax: StartupFileSyntax
): string {
  const [, quote, name = '', word = ''] = whole ?? []
  const known = variables.get(name)
  if (known !== undefined) {
    return known
  }
  // An uncertain variable keeps the raw text, except in its own default: there only certain assignments count.
  if (!whole || (variables.has(name) && !isOwnDefault)) {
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
  const variables = startupVariables(home, configHome)
  return parseAssignedValue(zshEnv ?? '', 'ZDOTDIR', 'parameter', variables) ?? home
}

// Unterminated escapes/quotes and unquoted whitespace fall back to whole-value unquoting.
const SHELL_WORD_SEGMENT = /'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^'"\s\\]+/gy
// Unquoted `\x` is literal `x`; inside double quotes `\` escapes only `$`, `` ` ``, `"` and `\`.
// Expand in one pass so an escaped `\$HOME` or `\~` never turns back into an expandable one.
// Only whole values and default words keep expanding a leading `~` inside double quotes.
// Every token has the same groups: braced name, its default word, bare name, escaped character.
const VARIABLE = String.raw`\$\{(\w+)(?::?[-=]((?:\$\{\w+\}|[^{}])*))?\}|\$(\w+)`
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
    (match, braced?: string, word?: string, bare?: string, escaped?: string) => {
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
      // A default applies only to a variable these files never assign; other unknown values stay as written.
      const useDefault = word !== undefined && !variables.has(name)
      return (
        variables.get(name) ??
        (useDefault ? expandTokens(word, variables, token, keptEscape) : match)
      )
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
 * Static hint only: active-shell startup order, last assignment wins; no conditionals or sourcing; expands tilde, ${NAME:-word} and variables that earlier top-level lines assign.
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
export function readBashStartupEnvVar(name: string, home: string): string | undefined {
  return readStartupFilesEnvVar(name, home, 'bash', undefined)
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

  const cacheKey = `${name}\0${home}\0${shell ?? ''}\0${configHome ?? ''}`
  const cached = cache.get(cacheKey)
  if (cache.has(cacheKey)) {
    // Keep frequently used homes warm when historical homes churn.
    cache.delete(cacheKey)
    cache.set(cacheKey, cached)
    return cached
  }

  let lastMatch: string | undefined

  const { paths, syntax } = shellStartupFiles(home, shell, configHome)
  const contents = paths.map(readStartupFile).filter((content) => content !== null)
  if (contents.some((content) => content.includes(name))) {
    const variables = startupVariables(home, configHome)
    for (const content of contents) {
      lastMatch = parseAssignedValue(content, name, syntax, variables, lastMatch)
    }
  }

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
