import {
  isShebangLine,
  parseSetupScriptShebang,
  stripLeadingShebangLine
} from '../../shared/workspace-setup/setup-script-shebang'

// Reject POSIX scripts before cmd can leave setup half-applied.
const WINDOWS_RUNNER_SHEBANG_REFUSAL = [
  'echo Orca setup: this script starts with a "#!" interpreter line, so it needs a POSIX shell. 1>&2',
  'echo Orca setup: this worktree runs setup through cmd.exe, which cannot execute it. 1>&2',
  'echo Orca setup: set the Windows terminal shell to Git Bash, or rewrite the script in cmd syntax. 1>&2',
  'exit /b 1',
  ''
].join('\r\n')

export function buildWindowsRunnerScript(script: string): string {
  // Inherited delayed expansion would consume literal ! characters in user scripts.
  const header = '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n'
  // cmd /c reports the last command's code, not ERRORLEVEL, when exit /b runs inside a ( ) block.
  // Running the script as a subroutine makes the top-level exit /b report what the script set.
  let runnerScript = `${header}call :orca_setup_script\r\nexit /b %errorlevel%\r\n:orca_setup_script\r\n`
  let isFirstLine = true
  let state: CmdParseState = { blockDepth: 0, inForSet: false }
  let continuedCommand = ''

  for (const rawLine of iterateLfScriptLines(script)) {
    if (isFirstLine) {
      isFirstLine = false
      if (isShebangLine(rawLine.trim())) {
        return `${header}${WINDOWS_RUNNER_SHEBANG_REFUSAL}`
      }
    }
    // cmd joins a line ending in ^ with the next one, and that ^ escapes the next line's first
    // character, so the joined line keeps it. A rem line does not continue; a :: line does.
    const segment = continuedCommand ? rawLine.trimEnd() : rawLine.trim()
    const command = `${continuedCommand}${segment}`
    const continues = continuedCommand
      ? segment === '' || endsWithLineContinuation(segment, 1)
      : endsWithLineContinuation(segment, 0) && (state.inForSet || !startsWithRem(segment))
    continuedCommand = continues ? command : ''
    if (continues) {
      continue
    }
    const line = buildRunnerLine(command, state)
    runnerScript += line.text
    state = line.state
  }

  // A ^ on the last line continues into nothing, so cmd drops it.
  return continuedCommand
    ? `${runnerScript}${buildRunnerLine(continuedCommand.slice(0, -1), state).text}`
    : runnerScript
}

type CmdParseState = { blockDepth: number; inForSet: boolean }

function buildRunnerLine(
  command: string,
  state: CmdParseState
): { text: string; state: CmdParseState } {
  if (!command) {
    return { text: '\r\n', state }
  }
  const line = callEachCommand(command, state)
  // Stop on failure; exit /b without a code keeps ERRORLEVEL, which is safe inside a ( ) block.
  // Skip it after a line that opens a block, where it would run before a `npm ci || (` fallback,
  // inside a for set, where cmd would read it as set items, and after a comment or label, which
  // leaves the previous command's ERRORLEVEL in place.
  const skipCheck = line.comment || line.opensBlock || line.state.inForSet
  return {
    text: `${line.text}\r\n${skipCheck ? '' : 'if errorlevel 1 exit /b\r\n'}`,
    state: line.state
  }
}

const IF_UNARY_OPERATORS = new Set(['exist', 'defined', 'errorlevel', 'cmdextversion'])
const IF_COMPARISON_OPERATORS = new Set(['==', 'equ', 'neq', 'lss', 'leq', 'gtr', 'geq'])
const IF_ARGUMENT_SEPARATORS = ' \t,;='
const IF_OPERATOR_SEPARATORS = ' \t,;'
const CMD_WORD_TERMINATORS = ' \t&|<>()"^:/'
const COMMAND_PREFIX_CHARS = ' \t@('
const NOT_CALLED_WORDS = new Set(['call', 'goto', 'if'])

// call returns from npm/pnpm batch shims but cannot run if, for, rem, labels or ( ) blocks,
// so call each command those statements run instead of the whole line.
function callEachCommand(
  line: string,
  state: CmdParseState
): {
  text: string
  state: CmdParseState
  comment: 'rem' | 'label' | null
  opensBlock: boolean
} {
  let { blockDepth, inForSet } = state
  let text = ''
  let copied = 0
  let index = 0
  let atCommandStart = true
  let opensBlock = false
  let reachedStatement = false

  while (index < line.length) {
    if (inForSet) {
      // A for set can span lines; its items are data up to the ) before do.
      const setEnd = scanUntil(line, index, ')')
      if (setEnd === line.length) {
        break
      }
      inForSet = false
      const doEnd = forDoEnd(line, setEnd)
      if (doEnd === -1) {
        // cmd rejects a for it cannot parse; leave the rest as written so each line is scanned once.
        break
      }
      index = doEnd
      continue
    }

    if (!atCommandStart) {
      // ) ends a command only inside a block; cmd reads ( in arguments as text.
      index = scanUntil(line, index, blockDepth > 0 ? ')&|' : '&|')
      if (index === line.length) {
        continue
      }
      if (line[index] === ')') {
        blockDepth--
        const elseEnd = keywordEnd(line, skipBlanks(line, index + 1), 'else')
        atCommandStart = elseEnd !== -1
        index = atCommandStart ? elseEnd : index + 1
      } else {
        const separatorEnd = commandSeparatorEnd(line, index)
        atCommandStart = separatorEnd !== -1
        index = atCommandStart ? separatorEnd : index + 1
      }
      continue
    }

    const char = line[index]
    if (COMMAND_PREFIX_CHARS.includes(char)) {
      if (char === '(') {
        blockDepth++
        opensBlock = true
      }
      index++
      continue
    }
    opensBlock = false
    const wordEnd = scanUntil(line, index, CMD_WORD_TERMINATORS)
    const word = line.slice(index, wordEnd).toLowerCase()
    if (char === ':' || word === 'rem') {
      const comment = reachedStatement ? null : char === ':' ? 'label' : 'rem'
      return {
        text: text + line.slice(copied),
        state: { blockDepth, inForSet },
        comment,
        opensBlock
      }
    }
    reachedStatement = true
    if (word === 'for') {
      const setStart = scanUntil(line, wordEnd, '(')
      if (setStart === line.length) {
        break
      }
      inForSet = true
      index = setStart + 1
      continue
    }
    const conditionEnd = word === 'if' ? ifConditionEnd(line, wordEnd) : -1
    if (conditionEnd !== -1) {
      index = conditionEnd
      continue
    }
    atCommandStart = false
    if (char !== ')' && !NOT_CALLED_WORDS.has(word)) {
      text += `${line.slice(copied, index)}call `
      copied = index
    }
  }

  return {
    text: text + line.slice(copied),
    state: { blockDepth, inForSet },
    comment: null,
    opensBlock
  }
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
  return line.slice(start, scanUntil(line, start, CMD_WORD_TERMINATORS)).toLowerCase() === 'rem'
}

function ifConditionEnd(line: string, from: number): number {
  let [start, end] = cmdToken(line, from, IF_ARGUMENT_SEPARATORS)
  let token = line.slice(start, end).toLowerCase()
  if (token === '/i') {
    ;[start, end] = cmdToken(line, end, IF_ARGUMENT_SEPARATORS)
    token = line.slice(start, end).toLowerCase()
  }
  if (token === 'not') {
    ;[start, end] = cmdToken(line, end, IF_ARGUMENT_SEPARATORS)
    token = line.slice(start, end).toLowerCase()
  }
  if (!token) {
    return -1
  }
  if (!IF_UNARY_OPERATORS.has(token)) {
    // The left operand is read; == may carry the right operand with it.
    ;[start, end] = cmdToken(line, end, IF_OPERATOR_SEPARATORS)
    const operator = line.slice(start, end).toLowerCase()
    if (operator.length > 2 && operator.startsWith('==')) {
      return end
    }
    if (!IF_COMPARISON_OPERATORS.has(operator)) {
      return -1
    }
  }
  ;[start, end] = cmdToken(line, end, IF_ARGUMENT_SEPARATORS)
  return start === end ? -1 : end
}

// End of the do after a for set's closing ), or -1 when cmd cannot parse it.
function forDoEnd(line: string, setEnd: number): number {
  const doEnd = keywordEnd(line, skipBlanks(line, setEnd + 1), 'do')
  return doEnd !== -1 && (line[doEnd] === ' ' || line[doEnd] === '\t') ? doEnd : -1
}

function cmdToken(line: string, from: number, separators: string): [number, number] {
  let start = from
  while (start < line.length && separators.includes(line[start])) {
    start++
  }
  return [start, scanUntil(line, start, `${separators}&|<>()`)]
}

// Index of the first terminator outside quotes and ^ escapes, or line.length.
function scanUntil(line: string, from: number, terminators: string): number {
  let index = from
  while (index < line.length && !terminators.includes(line[index])) {
    if (line[index] === '"') {
      const closingQuote = line.indexOf('"', index + 1)
      index = closingQuote === -1 ? line.length : closingQuote + 1
    } else {
      index += line[index] === '^' ? 2 : 1
    }
  }
  return Math.min(index, line.length)
}

// True when the line ends in a ^ that is outside quotes and not itself escaped.
function endsWithLineContinuation(line: string, from: number): boolean {
  if (!line.endsWith('^')) {
    return false
  }
  let index = from
  while (index < line.length - 1) {
    if (line[index] === '"') {
      const closingQuote = line.indexOf('"', index + 1)
      if (closingQuote === -1) {
        return false
      }
      index = closingQuote + 1
    } else {
      index += line[index] === '^' ? 2 : 1
    }
  }
  return index === line.length - 1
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

export function* iterateLfScriptLines(script: string): Generator<string> {
  let lineStart = 0

  for (let index = 0; index < script.length; index++) {
    if (script.charCodeAt(index) !== 10) {
      continue
    }
    const lineEnd = index > lineStart && script.charCodeAt(index - 1) === 13 ? index - 1 : index
    yield script.slice(lineStart, lineEnd)
    lineStart = index + 1
  }

  if (lineStart <= script.length) {
    yield script.slice(lineStart)
  }
}

export function buildPosixRunnerScript(script: string): string {
  // bash <path> ignores shebang flags; replay them explicitly.
  const shebang = parseSetupScriptShebang(script)
  const declaredOptions = shebang?.shellOptions.length
    ? `set ${shebang.shellOptions.join(' ')}\n`
    : ''
  const body = shebang ? stripLeadingShebangLine(script) : script
  return `#!/usr/bin/env bash\nset -e\n${declaredOptions}${normalizeCrlfScriptLineEndings(body)}\n`
}

function normalizeCrlfScriptLineEndings(script: string): string {
  let crlfStart = script.indexOf('\r\n')
  if (crlfStart === -1) {
    return script
  }

  let normalized = script.slice(0, crlfStart)
  let chunkStart = crlfStart + 2
  normalized += '\n'
  crlfStart = script.indexOf('\r\n', chunkStart)

  while (crlfStart !== -1) {
    normalized += script.slice(chunkStart, crlfStart)
    normalized += '\n'
    chunkStart = crlfStart + 2
    crlfStart = script.indexOf('\r\n', chunkStart)
  }

  return `${normalized}${script.slice(chunkStart)}`
}
