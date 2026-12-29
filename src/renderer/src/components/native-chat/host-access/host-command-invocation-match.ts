import { isShellProcess } from '../../../../../shared/agent-status/process/shell-process-detection'
import {
  isAgentForegroundProcess,
  isAgentForegroundWrapperProcess,
  recognizeAgentProcess,
  recognizeAgentProcessFromCommandLine
} from '../../../../../shared/agent-status/process/agent-process-recognition'
import {
  scanInterpreterArgv,
  tokenizeCommandLine
} from '../../../../../shared/agent-status/process/agent-command-line-entrypoint'
import {
  isClientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

export type ExpectedAgentInvocation = { agent: 'codex' }

export type ExpectedCommandInvocation = {
  program: string
  args: readonly string[]
}

const SHELL_WORD_RE = /(?:"[^"]*"|'(?:[^']|'')*'|[^\s"'])+/g
const SHELL_SEGMENT_RE = /"([^"]*)"|'((?:[^']|'')*)'|([^\s"']+)/g
const UNQUOTED_SHELL_META_RE = /[|&;<>`]|\$\(/
const POWERSHELL_GET_COMMAND_RE =
  /^\s*&\s*\(\$\(if\s*\(\$c\s*=\s*Get-Command\s+("[^"]*"|'(?:[^']|'')*'|\S+)[\s\S]*?\)\)\.Source(?:\s+([\s\S]*))?$/i
const PROCESS_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i
const SCRIPT_EXT_RE = /\.(?:js|mjs|cjs)$/i

function unquoteShellWord(word: string, allowBareCallOperator: boolean): string | null {
  let result = ''
  for (const match of word.matchAll(SHELL_SEGMENT_RE)) {
    if (match[1] !== undefined) {
      result += match[1]
    } else if (match[2] !== undefined) {
      result += match[2].replace(/''/g, "'")
    } else if (match[3] !== undefined) {
      if (
        UNQUOTED_SHELL_META_RE.test(match[3]) &&
        !(allowBareCallOperator && word.trim() === '&')
      ) {
        return null
      }
      result += match[3]
    }
  }
  return result
}

function normalizeProgramName(raw: string, stripScriptExtension = false): string {
  const trimmed = raw.trim()
  const base = trimmed.split(/[\\/]/).pop() ?? trimmed
  const withoutProcessExt = base.replace(PROCESS_EXT_RE, '').toLowerCase()
  return stripScriptExtension ? withoutProcessExt.replace(SCRIPT_EXT_RE, '') : withoutProcessExt
}

function programNamesMatch(actual: string, expected: string): boolean {
  const normActual = normalizeProgramName(actual, true)
  const normExpected = normalizeProgramName(expected, true)
  if (!normActual || !normExpected) {
    return false
  }
  if (normActual === normExpected) {
    return true
  }
  const actualAgent = recognizeAgentProcess(normActual)
  const expectedAgent = recognizeAgentProcess(normExpected)
  return actualAgent !== null && expectedAgent !== null && actualAgent.agent === expectedAgent.agent
}

function tokenizeShellWords(raw: string): string[] | null {
  if (raw.replace(SHELL_WORD_RE, '').trim().length > 0) {
    return null
  }
  const tokens = raw.match(SHELL_WORD_RE) ?? []
  const result: string[] = []
  for (const token of tokens) {
    const unquoted = unquoteShellWord(token, false)
    if (unquoted === null) {
      return null
    }
    result.push(unquoted)
  }
  return result
}

/** Parses a setup command into its target executable and required arguments; returns null when not safely verifiable. */
export function parseExpectedCommandInvocation(command: string): ExpectedCommandInvocation | null {
  const psLookup = command.match(POWERSHELL_GET_COMMAND_RE)
  if (psLookup?.[1]) {
    const rawProgram = unquoteShellWord(psLookup[1], false)
    const program = rawProgram ? normalizeProgramName(rawProgram) : ''
    const args = psLookup[2] ? tokenizeShellWords(psLookup[2]) : []
    if (!program || isShellProcess(program) || !args || args.length === 0) {
      return null
    }
    return { program, args }
  }
  if (command.replace(SHELL_WORD_RE, '').trim().length > 0) {
    return null
  }
  const rawTokens = command.match(SHELL_WORD_RE) ?? []
  let programIndex = -1
  let program = ''
  for (let i = 0; i < rawTokens.length; i += 1) {
    const trimmed = rawTokens[i].trim()
    const unquoted = unquoteShellWord(trimmed, i === 0)
    if (unquoted === null) {
      return null
    }
    // Skip PowerShell call operator (`&`), POSIX `command`/`env`/`--` wrappers, and inline `KEY=VALUE` assignments.
    if (
      (trimmed === '&' && i === 0) ||
      trimmed === 'command' ||
      trimmed === 'env' ||
      trimmed === '--' ||
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)
    ) {
      continue
    }
    program = normalizeProgramName(unquoted)
    programIndex = i
    break
  }
  if (!program || programIndex === -1 || isShellProcess(program)) {
    return null
  }
  const args: string[] = []
  for (let i = programIndex + 1; i < rawTokens.length; i += 1) {
    const unquoted = unquoteShellWord(rawTokens[i], false)
    if (unquoted === null) {
      return null
    }
    args.push(unquoted)
  }
  // Without distinguishing arguments (e.g., bare `gemini`), a live process cannot be told from an unrelated run.
  return args.length > 0 ? { program, args } : null
}

const SYSTEM_BIN_PATH_RE = /^\/(?:usr\/)?s?bin\/[^/]+$/

/** Matches expected args exactly, or after allowlisted non-semantic distro wrapper flags (e.g., Arch `/usr/bin/codex`). */
function argsMatchExpected(
  actualArgs: readonly string[],
  expectedArgs: readonly string[]
): boolean {
  if (actualArgs.length < expectedArgs.length) {
    return false
  }
  const prefixLen = actualArgs.length - expectedArgs.length
  for (let i = 0; i < expectedArgs.length; i += 1) {
    if (actualArgs[prefixLen + i] !== expectedArgs[i]) {
      return false
    }
  }
  let k = 0
  while (k < prefixLen) {
    const tok = actualArgs[k]
    if (tok === '--config=check_for_update_on_startup=false') {
      k += 1
    } else if (
      (tok === '-c' || tok === '--config') &&
      k + 1 < prefixLen &&
      actualArgs[k + 1] === 'check_for_update_on_startup=false'
    ) {
      k += 2
    } else {
      return false
    }
  }
  return true
}

function matchDirectTokens(
  tokens: readonly string[],
  startIndex: number,
  expected: ExpectedCommandInvocation
): boolean {
  const first = tokens[startIndex]
  if (!first) {
    return false
  }
  if (programNamesMatch(first, expected.program)) {
    return argsMatchExpected(tokens.slice(startIndex + 1), expected.args)
  }
  // POSIX `ps` leaves spaces in argv[0] unquoted (e.g., `/Users/My Apps/codex login`).
  if (first.startsWith('/') && !SYSTEM_BIN_PATH_RE.test(first)) {
    const maxProgramIndex = tokens.length - expected.args.length - 1
    for (let i = startIndex + 1; i <= maxProgramIndex; i += 1) {
      const segment = tokens[i]
      if (
        segment.startsWith('/') ||
        segment.startsWith('./') ||
        segment.startsWith('../') ||
        segment.startsWith('-')
      ) {
        break
      }
      if (segment.includes('/') && programNamesMatch(segment, expected.program)) {
        return argsMatchExpected(tokens.slice(i + 1), expected.args)
      }
    }
  }
  return false
}

export function commandLineMatchesExpectedInvocation(
  commandLine: string,
  expected: ExpectedCommandInvocation
): boolean {
  const tokens = tokenizeCommandLine(commandLine)
  if (tokens.length === 0) {
    return false
  }
  const firstNormalized = normalizeProgramName(tokens[0])
  const entrypoint = scanInterpreterArgv(tokens, firstNormalized)
  if (entrypoint) {
    if ('inlineSourceIndex' in entrypoint) {
      return false
    }
    const expectedAgent = recognizeAgentProcess(expected.program)?.agent ?? null
    if (expectedAgent !== null) {
      return (
        recognizeAgentProcessFromCommandLine(commandLine, { includeHeadlessOneShot: true })
          ?.agent === expectedAgent &&
        argsMatchExpected(tokens.slice(entrypoint.index + 1), expected.args)
      )
    }
    return matchDirectTokens(tokens, entrypoint.index, expected)
  }
  return matchDirectTokens(tokens, 0, expected)
}

export function inspectionShowsSameRunningCommand(
  inspection: TerminalProcessInspection | null,
  expected: ExpectedCommandInvocation | ExpectedAgentInvocation | null
): boolean {
  if (
    !inspection ||
    isClientOnlyUnverifiableInspection(inspection) ||
    !expected ||
    ('program' in expected && isShellProcess(expected.program))
  ) {
    return false
  }
  if (
    inspection.runningWork === 'idle' ||
    inspection.idleShellProven === true ||
    inspection.childProcessEvidence === 'unverifiable'
  ) {
    return false
  }
  const running =
    inspection.runningWork === 'running' ||
    inspection.childProcessEvidence === 'children' ||
    (inspection.childProcessEvidence === undefined && inspection.hasChildProcesses)
  const { foregroundProcess, foregroundCommandLines: commandLines } = inspection
  if (!running || !foregroundProcess || isShellProcess(foregroundProcess)) {
    return false
  }
  if ('agent' in expected) {
    return (
      isAgentForegroundProcess(foregroundProcess, expected.agent) ||
      (isAgentForegroundWrapperProcess(foregroundProcess) &&
        !!commandLines?.some(
          (line) => recognizeAgentProcessFromCommandLine(line)?.agent === expected.agent
        ))
    )
  }
  if (!programNamesMatch(foregroundProcess, expected.program) || !commandLines?.length) {
    return false
  }
  return commandLines.some((line) => commandLineMatchesExpectedInvocation(line, expected))
}
