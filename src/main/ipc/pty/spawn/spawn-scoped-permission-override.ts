import {
  isPosixStartupShell,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'

const SHELL_OPERATOR_TOKENS = new Set(['&&', '||', ';', '|', '&', '>', '>>', '<', '<<'])
const UNSAFE_UNQUOTED_SHELL_CHARS = /[;&|<>`\n\r]|\$\(/
const POSIX_ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

const POSIX_SHELL_EXECUTABLES = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'fish'])
const CMD_EXECUTABLES = new Set(['cmd'])
const POWERSHELL_EXECUTABLES = new Set(['powershell', 'pwsh'])

const ENV_VALUE_FLAGS = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '--block-signal',
  '--default-signal',
  '--ignore-signal'
])

type LeadingWrapperSpec = {
  valueFlags: ReadonlySet<string>
  positionals: number
  allowsEnvAssignments?: boolean
}

const LEADING_WRAPPER_SPECS: Record<string, LeadingWrapperSpec> = {
  nice: { valueFlags: new Set(['-n', '--adjustment']), positionals: 0 },
  nohup: { valueFlags: new Set(), positionals: 0 },
  command: { valueFlags: new Set(), positionals: 0 },
  exec: { valueFlags: new Set(['-a']), positionals: 0 },
  time: { valueFlags: new Set(['-f', '--format', '-o', '--output']), positionals: 0 },
  timeout: { valueFlags: new Set(['-s', '--signal', '-k', '--kill-after']), positionals: 1 },
  sudo: {
    valueFlags: new Set([
      '-u',
      '-g',
      '-C',
      '-D',
      '-h',
      '-p',
      '-r',
      '-t',
      '-U',
      '-T',
      '--user',
      '--group',
      '--chdir',
      '--prompt',
      '--role',
      '--type',
      '--other-user',
      '--command-timeout'
    ]),
    positionals: 0,
    allowsEnvAssignments: true
  },
  doas: { valueFlags: new Set(['-u', '-C']), positionals: 0 },
  stdbuf: {
    valueFlags: new Set(['-i', '-o', '-e', '--input', '--output', '--error']),
    positionals: 0
  },
  setsid: { valueFlags: new Set(), positionals: 0 },
  caffeinate: { valueFlags: new Set(['-t', '-w']), positionals: 0 },
  ionice: {
    valueFlags: new Set(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata']),
    positionals: 0
  }
}

const DIRECT_PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'uvx'])
const PACKAGE_RUNNER_VALUE_FLAGS = new Set([
  '-p',
  '--package',
  '-c',
  '--call',
  '--from',
  '--with',
  '--with-editable',
  '--with-requirements',
  '--python',
  '--registry',
  '--cache',
  '--prefix',
  '--index-url',
  '--extra-index-url',
  '--dir',
  '-C'
])
const SCRIPT_INTERPRETERS = new Set(['node', 'bun', 'python', 'python3', 'ruby', 'perl'])
const INTERPRETER_VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--conditions',
  '-C',
  '-m',
  '-I',
  '-W',
  '-X',
  '--preload',
  '--env-file',
  '--config'
])
const INLINE_EVAL_INTERPRETER_MATCHERS: Record<string, (arg: string, name: string) => boolean> = {
  node: (arg, name) => name === '--eval' || name === '--print' || /^-[ep]/.test(arg),
  bun: (arg, name) => name === '--eval' || name === '--print' || /^-[ep]/.test(arg),
  python: (arg) => /^-[BEIOQSbdhisuvx]*c/.test(arg),
  python3: (arg) => /^-[BEIOQSbdhisuvx]*c/.test(arg),
  ruby: (arg) => /^-[SWadlnpsvw]*e/.test(arg),
  perl: (arg) => /^-[0-7CSUVWXaclnpstuvw]*[eE]/.test(arg)
}

function executableStem(token: string): string {
  const base = (token.split(/[\\/]/).pop() ?? '').toLowerCase()
  return base.replace(/\.(exe|cmd|bat|ps1)$/, '')
}

function isPowerShellEvalFlag(arg: string): boolean {
  const lower = arg.toLowerCase()
  return (
    lower === '-ec' ||
    (lower.startsWith('-c') && '-command'.startsWith(lower)) ||
    (lower.startsWith('-e') && '-encodedcommand'.startsWith(lower))
  )
}

function hasShellEvalFlags(stem: string, args: readonly string[]): boolean {
  if (POSIX_SHELL_EXECUTABLES.has(stem)) {
    for (const arg of args) {
      if (arg === '--') {
        return false
      }
      const lower = arg.toLowerCase()
      if (
        lower === '-c' ||
        lower === '--command' ||
        lower.startsWith('--command=') ||
        /^-[A-Za-z]*c$/.test(arg) ||
        (stem === 'fish' && /^-[A-Za-z]*c/.test(arg))
      ) {
        return true
      }
    }
    return false
  }
  if (CMD_EXECUTABLES.has(stem)) {
    return args.some((arg) => {
      const lower = arg.toLowerCase()
      return lower === '/c' || lower === '/k' || lower === '-c' || lower === '-k'
    })
  }
  if (POWERSHELL_EXECUTABLES.has(stem)) {
    return args.some(isPowerShellEvalFlag)
  }
  return false
}

function stepPastEnv(tokens: readonly string[], startIndex: number): number | 'unsafe' {
  let index = startIndex + 1
  while (index < tokens.length) {
    const arg = tokens[index]!
    if (arg === '--') {
      return index + 1
    }
    if (
      arg === '-S' ||
      arg === '--split-string' ||
      arg.startsWith('--split-string=') ||
      /^-[A-Za-z]*S/.test(arg)
    ) {
      return 'unsafe'
    }
    if (ENV_VALUE_FLAGS.has(arg)) {
      index += 2
      continue
    }
    if (arg.startsWith('-') || POSIX_ENV_ASSIGNMENT.test(arg)) {
      index += 1
      continue
    }
    break
  }
  return index
}

function stepPastWrapperSpec(
  tokens: readonly string[],
  startIndex: number,
  spec: LeadingWrapperSpec
): number {
  let index = startIndex + 1
  while (index < tokens.length) {
    const arg = tokens[index]!
    if (arg === '--') {
      index += 1
      break
    }
    if (spec.valueFlags.has(arg)) {
      index += 2
      continue
    }
    if (arg.startsWith('-')) {
      index += 1
      continue
    }
    if (spec.allowsEnvAssignments && POSIX_ENV_ASSIGNMENT.test(arg)) {
      index += 1
      continue
    }
    break
  }
  return Math.min(index + spec.positionals, tokens.length)
}

function skipRunnerFlags(
  tokens: readonly string[],
  startIndex: number,
  valueFlags: ReadonlySet<string>
): { targetIndex: number; sawCallFlag: boolean } {
  let index = startIndex
  let sawCallFlag = false
  while (index < tokens.length) {
    const arg = tokens[index]!
    if (arg === '--') {
      return { targetIndex: index + 1, sawCallFlag }
    }
    if (arg === '-c' || arg === '--call' || arg.startsWith('--call=')) {
      sawCallFlag = true
    }
    if (valueFlags.has(arg)) {
      index += 2
      continue
    }
    if (arg.startsWith('-')) {
      index += 1
      continue
    }
    break
  }
  return { targetIndex: index, sawCallFlag }
}

function resolveRunnerSubcommandTarget(
  tokens: readonly string[],
  commandIndex: number,
  stem: string
): { targetIndex: number; sawCallFlag: boolean } | null {
  if (DIRECT_PACKAGE_RUNNERS.has(stem)) {
    return skipRunnerFlags(tokens, commandIndex + 1, PACKAGE_RUNNER_VALUE_FLAGS)
  }
  if (stem === 'pnpm' || stem === 'yarn' || stem === 'npm') {
    const { targetIndex: subIdx } = skipRunnerFlags(
      tokens,
      commandIndex + 1,
      PACKAGE_RUNNER_VALUE_FLAGS
    )
    const sub = tokens[subIdx]
    if (sub === 'dlx' || sub === 'exec') {
      return skipRunnerFlags(tokens, subIdx + 1, PACKAGE_RUNNER_VALUE_FLAGS)
    }
  }
  if (stem === 'uv') {
    const { targetIndex: subIdx } = skipRunnerFlags(
      tokens,
      commandIndex + 1,
      PACKAGE_RUNNER_VALUE_FLAGS
    )
    const sub = tokens[subIdx]
    if (sub === 'run') {
      return skipRunnerFlags(tokens, subIdx + 1, PACKAGE_RUNNER_VALUE_FLAGS)
    }
    if (sub === 'tool' && tokens[subIdx + 1] === 'run') {
      return skipRunnerFlags(tokens, subIdx + 2, PACKAGE_RUNNER_VALUE_FLAGS)
    }
  }
  if (stem === 'bun' || stem === 'deno') {
    const { targetIndex: subIdx } = skipRunnerFlags(
      tokens,
      commandIndex + 1,
      INTERPRETER_VALUE_FLAGS
    )
    if (tokens[subIdx] === 'run') {
      return skipRunnerFlags(tokens, subIdx + 1, INTERPRETER_VALUE_FLAGS)
    }
  }
  return null
}

function isDenoEvalCommand(tokens: readonly string[], commandIndex: number): boolean {
  const { targetIndex: subIdx } = skipRunnerFlags(tokens, commandIndex + 1, INTERPRETER_VALUE_FLAGS)
  return tokens[subIdx] === 'eval'
}

function inspectCommandFrom(
  tokens: readonly string[],
  startIndex: number,
  shell: AgentStartupShell
): { unsafe: true } | { unsafe: false; commandIndex: number } {
  let index = startIndex
  while (index < tokens.length) {
    const token = tokens[index]!
    if (isPosixStartupShell(shell) && POSIX_ENV_ASSIGNMENT.test(token)) {
      index += 1
      continue
    }
    const stem = executableStem(token)
    if (stem === 'eval' || hasShellEvalFlags(stem, tokens.slice(index + 1))) {
      return { unsafe: true }
    }
    if (stem === 'env') {
      const next = stepPastEnv(tokens, index)
      if (next === 'unsafe') {
        return { unsafe: true }
      }
      index = next
      continue
    }
    const wrapperSpec = LEADING_WRAPPER_SPECS[stem]
    if (wrapperSpec) {
      index = stepPastWrapperSpec(tokens, index, wrapperSpec)
      continue
    }
    const runner = resolveRunnerSubcommandTarget(tokens, index, stem)
    if (runner) {
      if (
        runner.sawCallFlag ||
        (runner.targetIndex < tokens.length &&
          inspectCommandFrom(tokens, runner.targetIndex, shell).unsafe)
      ) {
        return { unsafe: true }
      }
      return { unsafe: false, commandIndex: index }
    }
    const evalMatcher = INLINE_EVAL_INTERPRETER_MATCHERS[stem]
    if (
      (evalMatcher && hasInterpreterEvalFlag(tokens, index + 1, evalMatcher)) ||
      (stem === 'deno' && isDenoEvalCommand(tokens, index))
    ) {
      return { unsafe: true }
    }
    return { unsafe: false, commandIndex: index }
  }
  return { unsafe: false, commandIndex: tokens.length }
}

function hasInterpreterEvalFlag(
  tokens: readonly string[],
  startIndex: number,
  matchesEvalFlag: (arg: string, name: string) => boolean
): boolean {
  let index = startIndex
  while (index < tokens.length) {
    const arg = tokens[index]!
    if (arg === '--' || !arg.startsWith('-')) {
      return false
    }
    const name = arg.split('=', 1)[0]!
    if (matchesEvalFlag(arg, name)) {
      return true
    }
    index += INTERPRETER_VALUE_FLAGS.has(arg) ? 2 : 1
  }
  return false
}

/**
 * Validates that a saved `agentCmdOverrides` command has simple argv-preserving syntax and does
 * not hide shell/string evaluation (such as `sh -c`, `env bash -c`, `env -S`, `npx -c`, or `eval`)
 * behind leading command wrappers.
 */
export function isSafeCommandOverride(
  trimmedOverride: string,
  parsed: {
    tokens: readonly string[]
    spans: readonly { start: number; end: number; divergesFromShell?: boolean }[]
  },
  shell: AgentStartupShell
): boolean {
  const { tokens, spans } = parsed
  if (tokens.length === 0 || tokens.at(-1) === '--') {
    return false
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    const span = spans[index]!
    const isPowerShellCallOp = shell === 'powershell' && index === 0 && token === '&'
    if (span.divergesFromShell && !isPowerShellCallOp) {
      return false
    }
    if (!isPowerShellCallOp && SHELL_OPERATOR_TOKENS.has(token)) {
      return false
    }
    const raw = trimmedOverride.slice(span.start, span.end)
    const isSingleQuoted = raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2
    if (!isPowerShellCallOp && !isSingleQuoted && UNSAFE_UNQUOTED_SHELL_CHARS.test(raw)) {
      return false
    }
    if (index > 0 && !/^[ \t]+$/.test(trimmedOverride.slice(spans[index - 1]!.end, span.start))) {
      return false
    }
  }
  const cmdStart = shell === 'powershell' && tokens[0] === '&' ? 1 : 0
  if (inspectCommandFrom(tokens, cmdStart, shell).unsafe) {
    return false
  }
  for (let index = cmdStart; index < tokens.length - 1; index += 1) {
    if (tokens[index] === '--' && inspectCommandFrom(tokens, index + 1, shell).unsafe) {
      return false
    }
  }
  return true
}

function isNestedWrapperOrInterpreterToken(
  tokens: readonly string[],
  index: number,
  shell: AgentStartupShell
): boolean {
  const token = tokens[index]
  if (!token) {
    return false
  }
  if (isPosixStartupShell(shell) && POSIX_ENV_ASSIGNMENT.test(token)) {
    return true
  }
  const stem = executableStem(token)
  if (
    stem === 'env' ||
    stem in LEADING_WRAPPER_SPECS ||
    SCRIPT_INTERPRETERS.has(stem) ||
    resolveRunnerSubcommandTarget(tokens, index, stem) !== null
  ) {
    return true
  }
  return stem === 'mise' && (tokens[index + 1] === 'exec' || tokens[index + 1] === 'x')
}

function resolvePackageRunnerHeadEnd(
  tokens: readonly string[],
  commandIndex: number,
  shell: AgentStartupShell
): number | null {
  const stem = executableStem(tokens[commandIndex]!)
  const runner = resolveRunnerSubcommandTarget(tokens, commandIndex, stem)
  if (runner) {
    const targetIndex = Math.min(runner.targetIndex, tokens.length - 1)
    if (
      runner.targetIndex < tokens.length &&
      isNestedWrapperOrInterpreterToken(tokens, runner.targetIndex, shell)
    ) {
      return resolveWrapperBoundaryFrom(tokens, runner.targetIndex, shell)
    }
    return targetIndex
  }
  if (SCRIPT_INTERPRETERS.has(stem)) {
    const { targetIndex } = skipRunnerFlags(tokens, commandIndex + 1, INTERPRETER_VALUE_FLAGS)
    return Math.min(targetIndex, tokens.length - 1)
  }
  return null
}

function resolveWrapperBoundaryFrom(
  wrapperTokens: readonly string[],
  startIndex: number,
  shell: AgentStartupShell
): number {
  const inspected = inspectCommandFrom(wrapperTokens, startIndex, shell)
  if (inspected.unsafe || inspected.commandIndex >= wrapperTokens.length) {
    return wrapperTokens.length - 1
  }
  const { commandIndex } = inspected
  const stem = executableStem(wrapperTokens[commandIndex]!)
  if (
    stem === 'mise' &&
    (wrapperTokens[commandIndex + 1] === 'exec' || wrapperTokens[commandIndex + 1] === 'x')
  ) {
    const dashIndex = wrapperTokens.indexOf('--', commandIndex + 2)
    if (dashIndex !== -1 && dashIndex + 1 < wrapperTokens.length) {
      return resolveWrapperBoundaryFrom(wrapperTokens, dashIndex + 1, shell)
    }
  }
  const runnerEnd = resolvePackageRunnerHeadEnd(wrapperTokens, commandIndex, shell)
  if (runnerEnd !== null) {
    return runnerEnd
  }
  // Generic wrapper binary: advance over leading non-flag subcommand tokens until the first option.
  let boundary = commandIndex
  while (boundary + 1 < wrapperTokens.length && !wrapperTokens[boundary + 1]!.startsWith('-')) {
    boundary += 1
  }
  return boundary
}

/**
 * Returns the index of the final wrapper/executable token inside `wrapperTokens` before the
 * wrapped agent's own arguments begin (so wrapper flags like `npx -y` stay intact while agent
 * flags like `--dangerously-skip-permissions --model sonnet` are stripped/rewritten).
 */
export function resolveWrapperOverrideHeadEnd(
  wrapperTokens: readonly string[],
  shell: AgentStartupShell
): number {
  if (wrapperTokens.length <= 1) {
    return 0
  }
  return resolveWrapperBoundaryFrom(wrapperTokens, 0, shell)
}
