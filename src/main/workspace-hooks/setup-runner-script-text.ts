import { iterateLfScriptLines, normalizeCrlfScriptLineEndings } from './setup-runner-script-lines'
import {
  posixDevcontainerSetup,
  windowsDevcontainerSetup,
  type DevcontainerSetup
} from './devcontainer-setup'
import {
  isShebangLine,
  parseSetupScriptShebang,
  stripLeadingShebangLine
} from '#shared/workspace-setup/setup-script-shebang'
import { WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE } from '#shared/agent-launch/startup/setup-runner-command'

// Only generated multi-repo batches scope a plain exit to the current repo's subroutine.
export const WINDOWS_SETUP_CHAIN_LABEL = ':orca_setup_chain'

// Reject POSIX scripts before cmd can leave setup half-applied.
const WINDOWS_RUNNER_SHEBANG_REFUSAL = [
  'echo Orca setup: at least one script starts with a "#!" interpreter line and needs a POSIX shell. 1>&2',
  'echo Orca setup: this worktree runs setup through cmd.exe, which cannot execute it. 1>&2',
  'echo Orca setup: all linked repositories must use the same setup shell. 1>&2',
  'echo Orca setup: select Git Bash and start every script with "#!/usr/bin/env bash", or use cmd syntax throughout. 1>&2',
  'exit /b 1',
  ''
].join('\r\n')

// cmd decodes each batch line in the console code page, but the runner is written as UTF-8.
// Read a non-ASCII script as UTF-8, then restore the caller's page: a pane console outlives the runner.
// chcp prints "<localized text>: <page>" (some locales end with "."); skip the switch if that fails.
const NON_ASCII_PATTERN = /[\u0080-\uffff]/
const UTF8_CODE_PAGE_ENTRY =
  'for /f "tokens=2 delims=:." %%c in (\'chcp\') do set /a orca_code_page=%%c\r\n' +
  'if defined orca_code_page chcp 65001 >nul\r\n'

// call doubles a quoted ^ and drops one level of %%. It doubles before it expands %, so a ^ read from
// a variable stays single. In a for body its two % must not match a loop variable: cmd refuses `,` as one,
// and replacing the x with the text after the ^ leaves only ", % or ^ behind the closing %.
const CARET_VARIABLE = '%%,orca_caret:x='
// A variable, not %%%%: a piped ( ) block is read again by a child cmd, which keeps %% as two.
const PERCENT_VARIABLE = '%%,orca_percent%%'
const ESCAPE_VARIABLES_ENTRY = 'set ",orca_caret=^x"\r\nset ",orca_percent=%%"\r\n'

// Hooks stop at the first failing line; a precheck runs every line and reports the last one's code, as sh does.
export function buildWindowsRunnerScript(
  script: string,
  failFast = true,
  steps?: DevcontainerSetup
): string {
  // Inherited delayed expansion would consume literal ! characters in user scripts.
  const header = `@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n${WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE}`
  if (isShebangLine(script.split('\n', 1)[0] ?? '')) {
    return header + WINDOWS_RUNNER_SHEBANG_REFUSAL
  }
  const body = (text: string): string => windowsScriptBody(text, failFast)
  const runnerBody = steps
    ? windowsDevcontainerSetup(steps, body, NONZERO_ERRORLEVEL_CHECK)
    : body(script)
  const entry = runnerBody.includes('%%,orca_') ? header + ESCAPE_VARIABLES_ENTRY : header
  // A top-level exit /b propagates a failure from inside a ( ) block to cmd /c.
  const start = NON_ASCII_PATTERN.test(script)
    ? `${entry}${UTF8_CODE_PAGE_ENTRY}call :orca_setup_script\r\nchcp %orca_code_page% >nul & exit /b %errorlevel%\r\n:orca_setup_script\r\n`
    : `${entry}call :orca_setup_script\r\nexit /b %errorlevel%\r\n:orca_setup_script\r\n`
  return start + runnerBody
}

function windowsScriptBody(script: string, failFast: boolean): string {
  let runnerScript = ''
  let state: CmdParseState = {
    blockDepth: 0,
    inForSet: false,
    forBodies: [],
    mayHideFor: false,
    scopedExit: script.startsWith(`${WINDOWS_SETUP_CHAIN_LABEL}\r\n`),
    delayedExpansion: /enabledelayedexpansion/i.test(script)
  }
  let continuedCommand = ''

  for (const rawLine of iterateLfScriptLines(script)) {
    // cmd joins a line ending in ^ with the next one, and that ^ escapes the next line's first
    // character, so the joined line keeps it. A rem line does not continue; a :: line does.
    // A ^ before a trailing blank escapes it and ends the line; the emitted line drops both, as cmd does.
    const segment = continuedCommand ? rawLine : rawLine.trimStart()
    const command = `${continuedCommand}${segment}`
    const continues = continuedCommand
      ? segment === '' || continuesOnNextLine(segment, 1)
      : continuesOnNextLine(segment, 0) && (state.inForSet || !startsWithRem(segment))
    continuedCommand = continues ? command : ''
    if (continues) {
      continue
    }
    const emitted = command.trimEnd()
    const line = buildRunnerLine(
      emitted !== command && continuesOnNextLine(emitted, 0)
        ? emitted.slice(0, -1).trimEnd()
        : emitted,
      state,
      failFast
    )
    runnerScript += line.text
    state = line.state
  }

  // A ^ on the last line continues into nothing, so cmd drops it.
  return continuedCommand
    ? `${runnerScript}${buildRunnerLine(continuedCommand.slice(0, -1).trimEnd(), state, failFast).text}`
    : runnerScript
}

type CmdParseState = {
  blockDepth: number
  inForSet: boolean
  /** Open for bodies: the block depth each starts at and its loop variable, or '' if unknown. */
  forBodies: { depth: number; variable: string }[]
  /** Syntax this parser cannot read came earlier, so a for body or block may be open unseen. */
  mayHideFor: boolean
  scopedExit: boolean
  delayedExpansion: boolean
}

// if errorlevel N means ERRORLEVEL >= N, so a crash code such as -1073741819 needs its own test.
const NONZERO_ERRORLEVEL_CHECK = 'if errorlevel 1 (exit /b) else if not errorlevel 0 exit /b'

function buildRunnerLine(
  command: string,
  state: CmdParseState,
  failFast: boolean
): { text: string; state: CmdParseState } {
  if (!command) {
    return { text: '\r\n', state }
  }
  const line = callEachCommand(command, state)
  // exit /b keeps ERRORLEVEL. No check before a block's body, inside a for set, or after a comment.
  const skipCheck = !failFast || line.isComment || line.opensBlock || line.state.inForSet
  return {
    text: `${line.text}\r\n${skipCheck ? '' : `${NONZERO_ERRORLEVEL_CHECK}\r\n`}`,
    state: line.state
  }
}

const IF_UNARY_OPERATORS = new Set(['exist', 'defined', 'errorlevel', 'cmdextversion'])
const IF_COMPARISON_OPERATORS = new Set(['==', 'equ', 'neq', 'lss', 'leq', 'gtr', 'geq'])
const IF_ARGUMENT_SEPARATORS = ' \t,;='
const IF_OPERATOR_SEPARATORS = ' \t,;'
const CMD_WORD_TERMINATORS = ' \t&|<>()"^:/'
const COMMAND_PREFIX_CHARS = ' \t@('
// Forms cmd reads but this parser does not: , ; or = as a blank, and a redirect before a for or an else.
const FOR_HEADER = /%%[^ \t,;=][ \t,;=]+in[ \t,;=(]/i
const UNREAD_COMMAND = /^(?:[,;=]|if(?:[,;=]|$))/
const UNREAD_ELSE = /^(?:[^&|)]|>&)*else/i
const NOT_CALLED_WORDS = new Set(['call', 'goto', 'if'])
// CALL re-expands paths. Require a blank since even cd/d can be a batch file (cd\d.cmd).
const PATH_AND_ENV_BUILTIN = /^(?:cd|chdir|pushd|set)[ \t]/i

// call returns from npm/pnpm batch shims but cannot run if, for, rem, labels or ( ) blocks,
// so call each command those statements run instead of the whole line.
function callEachCommand(
  line: string,
  state: CmdParseState
): {
  text: string
  state: CmdParseState
  isComment: boolean
  opensBlock: boolean
} {
  const next = { ...state }
  const escapable = isEscapableForCall(line, state.delayedExpansion)
  let text = ''
  let copied = 0
  let index = 0
  let opensBlock = false
  let reachedStatement = false
  let isComment = false

  while (index < line.length) {
    if (next.inForSet) {
      index = forSetEnd(line, index, next)
      continue
    }

    const char = line[index]
    if (COMMAND_PREFIX_CHARS.includes(char)) {
      if (char === '(') {
        next.blockDepth++
        opensBlock = true
      }
      index++
      continue
    }
    const { word, wordEnd } = firstCommandWord(line, index)
    if (char === ':' || word === 'rem') {
      isComment = !reachedStatement
      break
    }
    opensBlock = false
    reachedStatement = true
    if (word === 'for') {
      const setStart = scanUntil(line, wordEnd, '(')
      if (setStart === line.length) {
        break
      }
      next.inForSet = true
      const variable = /%%([\w#])\s+in\s*$/i.exec(line.slice(wordEnd, setStart))?.[1] ?? ''
      next.forBodies = [...next.forBodies, { depth: next.blockDepth, variable }]
      index = setStart + 1
      continue
    }
    const conditionEnd = word === 'if' ? ifConditionEnd(line, wordEnd) : -1
    if (conditionEnd !== -1) {
      index = conditionEnd
      continue
    }
    next.mayHideFor ||= UNREAD_COMMAND.test(word)
    const builtin = PATH_AND_ENV_BUILTIN.test(line.slice(index))
    if (char !== ')' && !builtin && !NOT_CALLED_WORDS.has(word)) {
      const called = callCommand(line, index, next, escapable)
      text += line.slice(copied, index) + called.text
      copied = called.end
    }
    index = nextCommandStart(line, index, next)
  }

  if (!next.inForSet) {
    // A body with no open block ends with its line.
    next.forBodies = next.forBodies.filter(({ depth }) => depth < next.blockDepth)
  }
  return { text: text + line.slice(copied), state: next, isComment, opensBlock }
}

// Index after the ) and do that end the open for set, or line.length if the rest stays as written.
function forSetEnd(line: string, from: number, state: CmdParseState): number {
  // A for set can span lines; its items are data up to the ) before do.
  const setEnd = scanUntil(line, from, ')')
  if (setEnd === line.length) {
    return line.length
  }
  state.inForSet = false
  const doEnd = forDoEnd(line, setEnd)
  if (doEnd === -1) {
    state.mayHideFor = true
    // Leave the rest as written so each line is scanned once.
    return line.length
  }
  return doEnd
}

// The start of the command at `from`, written with call; the line goes on as it was from `end`.
function callCommand(
  line: string,
  from: number,
  state: CmdParseState,
  escapable: boolean
): { text: string; end: number } {
  const { word, wordEnd } = firstCommandWord(line, from)
  // Change only the command token, never an argument (e.g. cmd /c exit 3) or an existing /b.
  const scopesExit = state.scopedExit && word === 'exit' && !/^\s*[/:]/.test(line.slice(wordEnd))
  const text = scopesExit ? 'call exit /b' : 'call '
  const copied = scopesExit ? wordEnd : from
  // blockDepth may miss a ( after unread syntax, so any ) ends the command then.
  const end = commandEnd(line, from, state.mayHideFor || state.blockDepth > 0)
  state.mayHideFor ||= FOR_HEADER.test(line.slice(from, end))
  // cmd re-parses a piped command in a child shell, where these escapes would not survive.
  if (!escapable || (line[end] === '|' && line[end + 1] !== '|')) {
    return { text, end: copied }
  }
  return {
    text: text + escapeForCall(line.slice(copied, end), state.forBodies, state.mayHideFor),
    end
  }
}

// Index of the next command after the one at `from`, or line.length. Notes the blocks closed on the way in `state`.
function nextCommandStart(line: string, from: number, state: CmdParseState): number {
  let index = from
  while (index < line.length) {
    // ) ends a command only inside a block; cmd reads ( in arguments as text.
    index = scanUntil(line, index, state.blockDepth > 0 ? ')&|' : '&|')
    if (index === line.length) {
      break
    }
    if (line[index] === ')') {
      state.blockDepth--
      state.forBodies = state.forBodies.filter(({ depth }) => depth <= state.blockDepth)
      const elseEnd = keywordEnd(line, skipBlanks(line, index + 1), 'else')
      if (elseEnd !== -1) {
        return elseEnd
      }
      state.mayHideFor ||= UNREAD_ELSE.test(line.slice(index + 1))
    } else {
      const separatorEnd = commandSeparatorEnd(line, index)
      if (separatorEnd !== -1) {
        return separatorEnd
      }
    }
    index++
  }
  return line.length
}

// Index of the &, | or, inside a block, ) that ends the command, or line.length.
function commandEnd(line: string, from: number, inBlock: boolean): number {
  const terminators = inBlock ? ')&|' : '&|'
  let end = scanUntil(line, from, terminators)
  while (line[end] === '&' && commandSeparatorEnd(line, end) === -1) {
    end = scanUntil(line, end + 1, terminators)
  }
  return end
}

// A % that cmd may pair differently would swallow the escapes, and delayed expansion reads ^ next to !.
function isEscapableForCall(line: string, delayedExpansion: boolean): boolean {
  const unpaired = line.replace(/%%|%(?![\d*~])[^%:"^&|<>]+%/g, '')
  return !unpaired.includes('%') && !(delayedExpansion && line.includes('!'))
}

// Makes a command's arguments reach it through call as a batch file would pass them without call.
function escapeForCall(
  command: string,
  forBodies: CmdParseState['forBodies'],
  mayHideFor: boolean
): string {
  if (forBodies.length > 0 || mayHideFor) {
    // call would pair a literal % in a for body with the % of an escape.
    const variables = forBodies.map(({ variable }) => variable).join('')
    const loopVariables = new RegExp(`%[^%]+%|%%(?:~[a-zA-Z]*)?[${variables}]`, 'g')
    if (command.replace(loopVariables, '').includes('%')) {
      return command
    }
  }
  const percent = forBodies.length > 0 ? '%%' : PERCENT_VARIABLE
  // cmd takes a redirect and its target out of the line before call reads it again.
  return command.replace(
    /[<>][ \t,;=]*(?:"[^"]*"?|\^.?|%[^%]*%|[^ \t,;="^<>&|%])*|\^[^%]?|"[^"]*"?|%%|%[^%]+%/g,
    (part) => {
      if (part === '%%') {
        return percent
      }
      if (part[0] !== '"') {
        return part
      }
      return part.replace(
        /%%|%[^%]+%|\^((?:[^"%^]|%[^%]+%)*)/g,
        (inner, afterCaret: string | undefined) => {
          if (inner === '%%') {
            return percent
          }
          return inner[0] === '^' ? `${CARET_VARIABLE}${afterCaret}%%` : inner
        }
      )
    }
  )
}

// A ^ continuation escapes the first character; cmd still reads the keyword after it.
function firstCommandWord(line: string, index: number): { word: string; wordEnd: number } {
  const wordStart = line[index] === '^' ? index + 1 : index
  const wordEnd = scanUntil(line, wordStart, CMD_WORD_TERMINATORS)
  return { word: line.slice(wordStart, wordEnd).toLowerCase(), wordEnd }
}

// End of a &, && or || that starts a new command, or -1 for a pipe or a >&/<& handle redirect.
function commandSeparatorEnd(line: string, index: number): number {
  const next = line[index + 1]
  if (line[index] === '|') {
    return next === '|' ? index + 2 : -1
  }
  if (line[index - 1] === '>' || line[index - 1] === '<') {
    return -1
  }
  return next === '&' ? index + 2 : index + 1
}

// cmd ends a rem comment at the line break, so a rem line ending in ^ does not continue.
function startsWithRem(line: string): boolean {
  let start = 0
  while (start < line.length && COMMAND_PREFIX_CHARS.includes(line[start])) {
    start++
  }
  return firstCommandWord(line, start).word === 'rem'
}

function ifConditionEnd(line: string, from: number): number {
  let { token, end } = cmdToken(line, from, IF_ARGUMENT_SEPARATORS)
  if (token === '/i') {
    ;({ token, end } = cmdToken(line, end, IF_ARGUMENT_SEPARATORS))
  }
  if (token === 'not') {
    ;({ token, end } = cmdToken(line, end, IF_ARGUMENT_SEPARATORS))
  }
  if (!token) {
    return -1
  }
  if (!IF_UNARY_OPERATORS.has(token)) {
    // The left operand is read; == may carry the right operand with it.
    const operator = cmdToken(line, end, IF_OPERATOR_SEPARATORS)
    if (operator.token.length > 2 && operator.token.startsWith('==')) {
      return operator.end
    }
    if (!IF_COMPARISON_OPERATORS.has(operator.token)) {
      return -1
    }
    end = operator.end
  }
  const rightOperand = cmdToken(line, end, IF_ARGUMENT_SEPARATORS)
  return rightOperand.token ? rightOperand.end : -1
}

// End of the do after a for set's closing ), or -1 when cmd cannot parse it.
function forDoEnd(line: string, setEnd: number): number {
  const doEnd = keywordEnd(line, skipBlanks(line, setEnd + 1), 'do')
  return doEnd !== -1 && (line[doEnd] === ' ' || line[doEnd] === '\t') ? doEnd : -1
}

// Reads the lowercased token after the separators and returns the index after it.
function cmdToken(line: string, from: number, separators: string): { token: string; end: number } {
  let start = from
  while (start < line.length && separators.includes(line[start])) {
    start++
  }
  const end = scanUntil(line, start, `${separators}&|<>()`)
  return { token: line.slice(start, end).toLowerCase(), end }
}

// Index of the first terminator outside quotes and ^ escapes, or line.length.
function scanUntil(line: string, from: number, terminators: string): number {
  return Math.min(walkCmdText(line, from, terminators), line.length)
}

// cmd continues a line only when its very last character is a ^ outside quotes and not escaped.
function continuesOnNextLine(line: string, from: number): boolean {
  return line.endsWith('^') && walkCmdText(line, from, '') > line.length
}

// Steps over quoted text and ^ escapes up to a terminator. A ^ on the last character steps
// over the line break it escapes, one past line.length.
function walkCmdText(line: string, from: number, terminators: string): number {
  let index = from
  while (index < line.length && !terminators.includes(line[index])) {
    if (line[index] === '"') {
      const closingQuote = line.indexOf('"', index + 1)
      index = closingQuote === -1 ? line.length : closingQuote + 1
    } else {
      index += line[index] === '^' ? 2 : 1
    }
  }
  return index
}

function skipBlanks(line: string, from: number): number {
  let index = from
  while (line[index] === ' ' || line[index] === '\t') {
    index++
  }
  return index
}

function keywordEnd(line: string, from: number, keyword: string): number {
  const end = from + keyword.length
  if (line.slice(from, end).toLowerCase() !== keyword) {
    return -1
  }
  return end === line.length || ' \t('.includes(line[end]) ? end : -1
}

export function buildPosixRunnerScript(script: string, steps?: DevcontainerSetup): string {
  // bash <path> ignores shebang variables and flags; replay them explicitly.
  const shebang = parseSetupScriptShebang(script)
  const declaredEnv = shebang?.envAssignments.length
    ? `export ${shebang.envAssignments.join(' ')}\n`
    : ''
  const declaredOptions = shebang?.shellOptions.length
    ? `set ${shebang.shellOptions.join(' ')}\n`
    : ''
  const body = steps ? posixDevcontainerSetup(steps) : stripLeadingShebangLine(script)
  return `#!/usr/bin/env bash\nset -e\n${declaredEnv}${declaredOptions}${normalizeCrlfScriptLineEndings(body)}\n`
}
