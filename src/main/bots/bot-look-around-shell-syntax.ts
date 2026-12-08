// How a look-around command reads as shell text: its characters, its chain parts and their words,
// and the shell syntax named when a part isn't plain words.

import { ORCA_CLI_SHELL_LAUNCHER } from '../../shared/cli/orca-cli-display-command'

/** The shell a command runs in: Bash (or Codex's sh wrapper), or Claude's PowerShell tool on Windows. */
export type LookAroundShell = 'bash' | 'powershell'

/** A shell can read nothing else into these: no globs, braces, tildes, history or expansion. */
const PLAIN_WORD = /^[A-Za-z0-9._/:=@,+-]+$/
/** Worker-readonly also allows non-leading `~` (e.g. `HEAD~1`) when not preceded by `=` or `:`. */
const WORKER_READONLY_PLAIN_WORD = /^[A-Za-z0-9._/:=@,+-][A-Za-z0-9._/:=@,+~-]*$/

function isAllowedPlainWord(word: string, options: WordsOptions): boolean {
  if (word.startsWith('=')) {
    return false
  }
  if (!options.allowSafeDoubleQuotes) {
    return PLAIN_WORD.test(word)
  }
  return WORKER_READONLY_PLAIN_WORD.test(word) && !/[=:]~/.test(word)
}

/** PowerShell reads curly quotes as quotes and these dashes as `-`, so a quoted value could close
 *  early; refused in both shells, since a command string may reach either. */
const CURLY_QUOTE_OR_DASH = /[\u2013-\u201E]/

/** Control and invisible characters a shell or a program may read differently from this check. */
// oxlint-disable-next-line no-control-regex -- these are the characters refused
const INVISIBLE = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F\x85\u2028\u2029\uFEFF]/

/** Why a command's characters can't be checked as written: control or invisible characters, or
 *  PowerShell's curly quotes and dashes. Null when they can. */
export function characterRefusal(command: string, options: WordsOptions = {}): string | null {
  if (INVISIBLE.test(command)) {
    return syntaxRefusal('a control or invisible character', options)
  }
  const curly = CURLY_QUOTE_OR_DASH.exec(command)
  return curly
    ? syntaxRefusal(`a curly quote or dash ("${curly[0]}"; use straight ' and -)`, options)
    : null
}

/** Strips spaces and tabs only: `trim()` would also take newlines and a BOM the shell still reads. */
export function trimBlanks(text: string): string {
  return text.replace(/^[ \t]+|[ \t]+$/g, '')
}

/** `spliced`: single-quoted runs joined by POSIX `'\''` apostrophes. */
type Word = { text: string; quoted: boolean; spliced?: true }

export type WordsOptions = {
  /** Allow literal double-quoted strings with no `$`, `` ` ``, `\`, `!` or newlines (used by worker-readonly). */
  allowSafeDoubleQuotes?: boolean
  /** Allow newlines inside literal single-quoted arguments, and apostrophes spliced into them as
   *  `'\''` (used by worker-readonly for reporting commands). */
  allowMultilineSingleQuotes?: boolean
  /** Context label for syntax refusal copy (defaults to `'look-around'`). */
  context?: 'look-around' | 'worker-readonly'
}

/**
 * Splits a command into words: plain words, single-quoted text, and optionally safe double-quoted
 * literal text with no expansion or escape characters. Null for anything else, so no shell syntax
 * (piping, redirection, expansion, globs) reaches the checks.
 */
export function words(command: string, options: WordsOptions = {}): Word[] | null {
  const pattern = options.allowSafeDoubleQuotes
    ? options.allowMultilineSingleQuotes
      ? /(?<=^|[ \t])(?:'(?<single>[^']*)'(?<splices>(?:\\''[^']*')*)|"(?<double>[^"\\$`!\n\r]*)"|(?<plain>[^\s'"]+))(?=[ \t]|$)/g
      : /(?<=^|[ \t])(?:'(?<single>[^'\n\r]*)'|"(?<double>[^"\\$`!\n\r]*)"|(?<plain>[^\s'"]+))(?=[ \t]|$)/g
    : /(?<=^|[ \t])(?:'(?<single>[^'\n\r]*)'|(?<plain>[^\s']+))(?=[ \t]|$)/g
  const out: Word[] = []
  let consumed = ''
  for (const match of command.matchAll(pattern)) {
    const whole = match[0]
    const { single, splices, double, plain } = match.groups ?? {}
    if (plain !== undefined && !isAllowedPlainWord(plain, options)) {
      return null
    }
    if (single !== undefined) {
      out.push(
        splices
          ? { text: single + splices.replace(/\\''([^']*)'/g, "'$1"), quoted: true, spliced: true }
          : { text: single, quoted: true }
      )
    } else if (double !== undefined) {
      out.push({ text: double, quoted: true })
    } else {
      out.push({ text: plain ?? '', quoted: false })
    }
    consumed += whole
  }
  // Anything a word didn't take (a stray quote, a newline) is syntax this check can't read.
  const gaps = (text: string) => text.replace(/[ \t]/g, '')
  return gaps(consumed) === gaps(command) ? out : null
}

/**
 * Splits a command at `;`, `&&` and `||` outside quotes. Where this misreads the shell's
 * quoting, a part keeps a stray quote and `words` refuses it.
 */
export function chainParts(command: string, options: WordsOptions = {}): string[] {
  const parts: string[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (quote !== null) {
      if (char === quote) {
        quote = null
      }
    } else if (char === '\\' && options.allowMultilineSingleQuotes) {
      // Outside quotes a backslash escapes the next character, as `'\''` escapes its apostrophe.
      index += 1
    } else if (char === "'" || (options.allowSafeDoubleQuotes && char === '"')) {
      quote = char
    } else if (char === ';' || ('&|'.includes(char) && command[index + 1] === char)) {
      parts.push(trimBlanks(command.slice(start, index)))
      index += char === ';' ? 0 : 1
      start = index + 1
    }
  }
  parts.push(trimBlanks(command.slice(start)))
  return parts
}

/** The one redirect a read may end with: stderr into the output, or (Bash) away. */
export const TRAILING_REDIRECT: Record<LookAroundShell, RegExp> = {
  bash: /[ \t]+2>(?:&1|\/dev\/null)$/,
  powershell: /[ \t]+2>&1$/
}

/** One argv word as shlex joins it: literal runs of 'single quotes', "double quotes" with no `$`,
 *  `` ` `` or `!` and only shlex's `\"` and `\\` escapes, and `\'`. Single-quoted runs never touch,
 *  since zsh's RC_QUOTES reads `''` as `'`. */
const SHLEX_WORD = String.raw`((?:'[^']*'(?!')|"(?:[^"\\$\`!]|\\["\\])*"|\\')+)`
const LITERAL_RUN = /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(')/g

function shlexWord(word: string): string {
  return word.replace(
    LITERAL_RUN,
    (_, single, double, quote) => single ?? double?.replace(/\\(.)/g, '$1') ?? quote
  )
}

/** Codex shows a command as its argv joined by shlex, `/bin/zsh -lc <command>`: a bare shell name
 *  or a system shell path, and nothing else before it, or the prefix could itself run something. */
const SHELL_WRAPPER = new RegExp(
  String.raw`^(?:(?:\/usr|\/usr\/local|\/opt\/homebrew)?\/bin\/)?(?:ba|z)?sh[ \t]+-l?c[ \t]+${SHLEX_WORD}$`
)

/** The command a shell wrapper runs, checked whole; anything else unchanged. */
export function unwrapShell(command: string): string {
  const trimmed = trimBlanks(command)
  const wrapped = SHELL_WRAPPER.exec(trimmed)
  return wrapped ? shlexWord(wrapped[1]) : trimmed
}

/** Codex on Windows runs a non-login command as `<powershell> -NoProfile -Command <script>`,
 *  shlex-joined. Only the system's Windows PowerShell or an installed PowerShell 7 may be the
 *  prefix, and `-NoProfile` is required so startup profiles never run outside the approved read. */
const POWERSHELL_WRAPPER = new RegExp(
  String.raw`^${SHLEX_WORD}[ \t]+-NoProfile[ \t]+-Command[ \t]+${SHLEX_WORD}$`
)
const SYSTEM_POWERSHELL =
  /^[a-z]:\\(?:windows\\system32\\windowspowershell\\v1\.0\\powershell|program files\\powershell\\\d+(?:-preview)?\\pwsh)\.exe$/

/** The script a Codex PowerShell wrapper runs, or null when the command isn't one. */
export function unwrapCodexPowerShell(command: string): string | null {
  const wrapped = POWERSHELL_WRAPPER.exec(command)
  return wrapped && SYSTEM_POWERSHELL.test(shlexWord(wrapped[1]).toLowerCase())
    ? shlexWord(wrapped[2])
    : null
}

/** How a bot's preamble names this session's own CLI on POSIX; Orca seals the variable. */
export const BOT_CLI_PREFIX = `${ORCA_CLI_SHELL_LAUNCHER} `

/** Shell syntax a look-around command may not use, named for the refusal, with the matched text or not. */
const SHELL_SYNTAX: readonly (readonly [RegExp, string, boolean])[] = [
  [/\n|\r/, 'a second line', false],
  [/"/, "double quotes (use 'single quotes')", false],
  [/\|/, 'a pipe', true],
  [/\d*(?:>>?|<)(?:&\d*-?)?/, 'a redirect', true],
  [/&/, 'running in the background', true],
  [/\$\(?|`/, 'expansion', true]
]

function syntaxRefusal(what: string, options: WordsOptions = {}): string {
  if (options.context === 'worker-readonly') {
    return `This --readonly worker runs plain read-only and orchestration commands, chained only with ;, && or || and ending at most in 2>&1: ${what} isn't allowed. Use plain words, 'single quotes' (required for multi-line text or backticks/$/!/\\), or safe "double quotes".`
  }
  return `Looking around runs plain reads, chained only with ;, && or || and ending at most in 2>&1: ${what} isn't allowed. Use plain words or 'single quotes'.`
}

/** Names the shell syntax that kept `command` from splitting into plain words. */
export function shellSyntaxRefusal(command: string, options: WordsOptions = {}): string {
  const unquoted = options.allowSafeDoubleQuotes
    ? command.replace(
        options.allowMultilineSingleQuotes
          ? /'[^']*'|"[^"\\$`!\n\r]*"/g
          : /'[^'\n\r]*'|"[^"\\$`!\n\r]*"/g,
        "''"
      )
    : command.replace(/'[^'\n\r]*'/g, "''")
  for (const [pattern, name, show] of SHELL_SYNTAX) {
    const match = pattern.exec(unquoted)
    if (match) {
      const label =
        name.startsWith('double quotes') && options.allowSafeDoubleQuotes
          ? 'double quotes containing \\, $, `, ! or a newline (use single quotes instead)'
          : show
            ? `${name} ("${match[0]}")`
            : name
      return syntaxRefusal(label, options)
    }
  }
  const word = unquoted.split(/[ \t]+/).find((part) => part && !PLAIN_WORD.test(part))
  return syntaxRefusal(`"${word ?? command}"`, options)
}

/** Words PowerShell would pass differently from how they read: splatting, arrays, and values
 *  Windows PowerShell 5.1 re-quotes into other arguments. */
export function powerShellWordRefusal(
  parts: readonly Word[],
  options: WordsOptions = {}
): string | null {
  for (const { text, quoted } of parts) {
    if (quoted && text.includes('"')) {
      return syntaxRefusal("a double quote inside 'single quotes' in PowerShell", options)
    }
    if (quoted && (text === '' || text.endsWith('\\'))) {
      return syntaxRefusal(`'${text}' (empty or ending in \\) in PowerShell`, options)
    }
    if (!quoted && text.startsWith('@')) {
      return syntaxRefusal(`"${text}" (splatting in PowerShell)`, options)
    }
    if (!quoted && text.includes(',')) {
      return syntaxRefusal(
        `"${text}" (an array in PowerShell; repeat the flag per value, as in --json a --json b)`,
        options
      )
    }
  }
  return null
}

/** On Windows a bare name may resolve to a `.cmd` or `.bat` launcher, which cmd.exe re-parses,
 *  from PowerShell or Git Bash: a quoted `&`, `|`, `<`, `>` or `^` reaches it as an operator,
 *  `%VAR%` and `!VAR!` expand, and a value without a space arrives unquoted, so `,` or `;` split it. */
export function windowsLauncherWordRefusal(
  parts: readonly Word[],
  options: WordsOptions = {}
): string | null {
  for (const { text, quoted } of parts) {
    if (quoted && /[\n\r]/.test(text)) {
      return syntaxRefusal('a newline inside a quoted argument on Windows', options)
    }
    if (quoted && /[&|<>^%!]/.test(text)) {
      return syntaxRefusal(
        `'${text}' (cmd.exe reads & | < > ^ % ! even in quotes on Windows)`,
        options
      )
    }
    if (quoted && /[,;]/.test(text) && !/[ \t]/.test(text)) {
      return syntaxRefusal(
        `'${text}' (cmd.exe splits a value at , or ; when it has no space; repeat the flag per value, as in --json a --json b)`,
        options
      )
    }
  }
  return null
}
