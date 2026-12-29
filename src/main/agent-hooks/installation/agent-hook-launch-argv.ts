import {
  normalizeAgentHookWriteTarget,
  type AgentHookWriteTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { extractAgentLaunchCommand } from '#shared/agent-launch/startup/agent-command-line-intent'
import { afterSourcedStartupFile } from '#shared/agent-launch/startup/agent-command-setup-prefix'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  PYTHON_PROCESS_RE,
  scanInterpreterArgv
} from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import { envProgramIndex } from '#shared/shell/command-resolution/env-program-index'
import { getCommandTokenPathBasename } from '#shared/shell/command-resolution/command-token-scanner'
import { CODEX_NATIVE_BASENAME } from '../../codex/structured/launch/codex-cli-static-wrappers'

function executableName(token: string): string {
  return getCommandTokenPathBasename(token)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')
}

function ollamaLaunch(words: string[]): string[] {
  if (words[1] !== 'launch') {
    return []
  }
  let integration: string | undefined
  for (let i = 2; i < words.length; i++) {
    const word = words[i]
    if (word === '--') {
      return integration ? [integration, ...words.slice(i + 1)] : []
    }
    if ((word === '--model' || word === '-m') && words[i + 1] && !words[i + 1].startsWith('-')) {
      i++
    } else if (word === '--yes' || word === '-y' || /^(?:--model=|-m).+/.test(word)) {
      continue
    } else if (!integration && /^[\w][\w-]*$/.test(word)) {
      integration = word
    } else {
      // --config prepares the integration without running it.
      return []
    }
  }
  return integration ? [integration] : []
}

// An option's operand can itself be an agent name. Unknown options make the child ambiguous.
function launcherOptionWidth(name: string, flag: string, value?: string): number {
  switch (name) {
    case 'nice':
      if (flag === '-n' || flag === '--adjustment') {
        return value && /^[+-]?\d+$/.test(value) ? 2 : 0
      }
      return /^(?:-n|--adjustment=|-)[+-]?\d+$/.test(flag) ? 1 : 0
    case 'proxychains':
    case 'proxychains4':
      return flag === '-f' && value ? 2 : flag === '-q' ? 1 : 0
    case 'caffeinate':
      if (flag === '-w' || flag === '-t') {
        return value && /^\d+$/.test(value) ? 2 : 0
      }
      return /^-[dimsu]+$/.test(flag) ? 1 : 0
    case 'firejail':
      return /^--(?:quiet|noprofile)$/.test(flag) ? 1 : 0
    default:
      return 0
  }
}

// Keep only arguments that reach the child. Never evaluate shell source to discover its command.
export function unwrapHookLauncher(
  tokens: string[],
  index: number,
  configuredSetup: boolean,
  planned?: TerminalAgent
): string[] | undefined {
  const name = executableName(tokens[index] ?? '')
  if (name === 'ollama') {
    return ollamaLaunch(tokens.slice(index))
  }
  if (name === 'gh') {
    if (tokens[index + 1] !== 'copilot') {
      return []
    }
    // gh forwards only the arguments after its separator, including Copilot's print flag.
    const args = tokens.slice(index + 2)
    const separator = args.indexOf('--')
    const flags = separator === -1 ? args : args.slice(0, separator)
    if (flags.some((arg) => /^(?:-h|--help|--remove)(?:=|$)/.test(arg))) {
      return []
    }
    return ['copilot', ...args.slice(separator + 1)]
  }
  if (name === 'nix') {
    if (!['develop', 'shell'].includes(tokens[index + 1])) {
      return []
    }
    let i = index + 2
    while (['--impure', '--no-write-lock-file'].includes(tokens[i])) {
      i++
    }
    if (tokens[i] && !tokens[i].startsWith('-')) {
      i++
    }
    return ['-c', '--command'].includes(tokens[i]) ? tokens.slice(i + 1) : []
  }
  const proxy = name === 'proxychains4' || name === 'proxychains'
  if (name === 'caffeinate' || name === 'firejail' || name === 'nice' || proxy) {
    let i = index + 1
    while (tokens[i]?.startsWith('-')) {
      if (tokens[i] === '--' && !proxy) {
        return tokens.slice(i + 1)
      }
      const width = launcherOptionWidth(name, tokens[i], tokens[i + 1])
      if (!width) {
        return []
      }
      i += width
    }
    return tokens.slice(i)
  }
  if (
    ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'].includes(name) &&
    /^-[il]*c[il]*$/.test(tokens[index + 1])
  ) {
    const source = tokens[index + 2]?.trim() ?? ''
    // The first argument after -c's script becomes $0. Only "$@" forwards the remaining arguments.
    const forward = name !== 'fish' && /[ \t]"\$@"$/.test(source)
    const script = forward ? source.slice(0, -4).trimEnd() : source
    const command = (configuredSetup ? afterSourcedStartupFile(script) : script).replace(
      /^(?:exec|command)[ \t]+(?:--[ \t]+)?/,
      ''
    )
    if (!command || /[;&|<>()$#\x60\r\n]/.test(command)) {
      return []
    }
    const argv = hookCommandTokens(command, 'posix')
    return forward && argv.length ? [...argv, ...tokens.slice(index + 4)] : argv
  }
  const runner = runnerProgram(tokens, index, planned)
  // A project script called "codex" can run anything. Only accept it as a saved agent command.
  if (runner?.kind === 'script' && !configuredSetup) {
    return []
  }
  return runner?.kind === 'package' ? runner.argv : undefined
}

// Only a known package can identify an agent in an unlabelled split. A package's basename is not enough.
const PACKAGE_EXECUTABLES = new Map([
  ['@anthropic-ai/claude-code', 'claude'],
  ['@openai/codex', 'codex'],
  ['@google/gemini-cli', 'gemini'],
  ['@github/copilot', 'copilot'],
  ['@xai-official/grok', 'grok'],
  ['opencode-ai', 'opencode'],
  ['@opencode/cli', 'opencode'],
  ['@earendil-works/pi-coding-agent', 'pi'],
  ['@mariozechner/pi-coding-agent', 'pi'],
  ['@oh-my-pi/pi-coding-agent', 'omp']
])

const RUNNER_OPTIONS = [
  '--prefix',
  '--cwd',
  '--dir',
  '--directory',
  '-C',
  '--workspace',
  '-w',
  '--filter',
  '-F',
  '--package',
  '-p',
  '--registry',
  '--project',
  '--with'
]
const RUNNER_SWITCHES = [
  '-y',
  '--yes',
  '--no-install',
  '--bun',
  '--silent',
  '-s',
  '--quiet',
  '-q',
  '--offline',
  '--prefer-offline'
]

function afterRunnerOptions(tokens: readonly string[], index: number, packages: string[]): number {
  while (tokens[index]?.startsWith('-')) {
    const token = tokens[index]
    if (RUNNER_SWITCHES.includes(token)) {
      index++
    } else if (RUNNER_OPTIONS.includes(token.split('=', 1)[0])) {
      if (/^(?:-p|--package)(?:=|$)/.test(token)) {
        packages.push(token.includes('=') ? token.slice(token.indexOf('=') + 1) : tokens[index + 1])
      }
      index += token.includes('=') ? 1 : 2
    } else {
      break
    }
  }
  return index
}

// A process name can identify a script even when its interpreter only checks it or reads stdin.
function skipsAgentScript(interpreter: string, options: string[]): boolean {
  return options.some((option, i) => {
    if (interpreter === 'pwsh' || interpreter === 'powershell') {
      return (
        /^--?(?:h|help|\?|v|version)$/i.test(option) &&
        !(interpreter === 'powershell' && /^\d/.test(options[i + 1] ?? ''))
      )
    }
    if (option === '--version' || option === '--help' || option.startsWith('--help-')) {
      return true
    }
    if (interpreter === 'node') {
      return ['-v', '-h', '--test', '--prof-process', '--v8-options', '--completion-bash'].includes(
        option
      )
    }
    if (PYTHON_PROCESS_RE.test(interpreter)) {
      return /^-[^-cmWX]*[hV?]/.test(option)
    }
    if (interpreter === 'fish') {
      return option === '--no-execute' || /^-[^-cCpdfDo]*[nhv]/.test(option)
    }
    return (
      /^-[a-zA-Z]*[ns]/.test(option) ||
      option === '--noexec' ||
      (option === 'noexec' && /^-[a-zA-Z]*o$/.test(options[i - 1]))
    )
  })
}

function runnerProgram(
  tokens: string[],
  index: number,
  planned?: TerminalAgent
): { argv: string[]; kind: 'program' | 'script' | 'package' } | undefined {
  const name = executableName(tokens[index] ?? '')
  const directRunner = name === 'npx' || name === 'bunx'
  if (name === 'direnv' && tokens[index + 1] === 'exec') {
    return { argv: tokens.slice(index + 3), kind: 'program' }
  }
  if (!directRunner && !['npm', 'pnpm', 'yarn', 'bun', 'mise', 'uv'].includes(name)) {
    return undefined
  }
  const packages: string[] = []
  const command = afterRunnerOptions(tokens, index + 1, packages)
  const verb = tokens[command]
  if (!directRunner && !['exec', 'dlx', 'x', 'run'].includes(verb)) {
    return undefined
  }
  let start = directRunner ? command : afterRunnerOptions(tokens, command + 1, packages)
  // A launcher's separator belongs to it, e.g. mise exec node@24 -- codex.
  const separator = tokens.indexOf('--', start)
  if (name === 'mise' && separator !== -1) {
    start = separator
  }
  const argv = tokens.slice(start)
  if (separator === start || (name === 'npm' && separator !== -1)) {
    // npm also consumes its first separator after the binary name (`npm exec codex -- exec`).
    argv.splice(separator - start, 1)
  }
  if (verb === 'run' && ['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    return { argv, kind: 'script' }
  }
  const launchesPackage =
    directRunner ||
    (name === 'npm' && (verb === 'exec' || verb === 'x')) ||
    ((name === 'pnpm' || name === 'yarn') && verb === 'dlx') ||
    (name === 'bun' && verb === 'x')
  const pkg = (packages.length ? packages[0] : argv[0])?.replace(/@[^/@]+$/, '')
  // @opencode/cli ships both names for the same binary.
  const executable =
    pkg === '@opencode/cli' && (planned === 'opencode2' || argv[0] === 'opencode2')
      ? 'opencode2'
      : PACKAGE_EXECUTABLES.get(pkg)
  // With --package, the next word can be any command. Require the package's actual binary.
  if (
    launchesPackage &&
    executable &&
    (!packages.length || (packages.length === 1 && argv[0] === executable))
  ) {
    argv[0] = executable
    return { argv, kind: 'package' }
  }
  // Don't mistake an unrelated scoped package such as @other/codex for the real executable.
  if (launchesPackage && pkg?.startsWith('@') && recognizeAgentProcess(argv[0])) {
    return { argv: [], kind: 'program' }
  }
  return { argv, kind: 'program' }
}

function agentInvocationTokens(tokens: string[], index = envProgramIndex(tokens)): string[] {
  const program = runnerProgram(tokens, index)?.argv ?? tokens.slice(index)
  const interpreter = executableName(program[0] ?? '')
  const entry = scanInterpreterArgv(program, interpreter)
  if (entry && 'inlineSourceIndex' in entry) {
    return []
  }
  // A configured Node or Python command can name a bare file that process detection skips.
  if (entry || interpreter === 'node' || PYTHON_PROCESS_RE.test(interpreter)) {
    const end = entry?.index ?? program.findIndex((word, i) => i > 0 && !word.startsWith('-'))
    if (skipsAgentScript(interpreter, program.slice(1, end < 0 ? undefined : end))) {
      return []
    }
  }
  if (entry) {
    program[entry.index] = entry.token.replace(/\.(?:[mc]?js|pyw?)$/i, '')
    return program.slice(entry.index)
  }
  return program
}

// Inspection commands and launchers without a recognized execution mode cannot stand in for an agent.
const NON_AGENT_PROGRAMS = new Set(
  (
    '. builtin cd command echo exec export false hash help printf set sleep source test true type unset ' +
    'cat git grep ls man ps readlink realpath rg where whereis which cmd findstr ' +
    'xargs pgrep pkill kill killall tasklist taskkill get-process stop-process ' +
    'get-command get-alias get-item get-childitem get-content test-path select-string ' +
    'write-host write-output write-verbose write-debug write-information write-warning write-error ' +
    'start-process saps start-job start-threadjob invoke-item ii wt explorer nohup setsid xdg-open ' +
    'npm pnpm yarn bun mise uv direnv ollama caffeinate firejail ' +
    'open start file find stat locate head tail less more rm cp mv touch curl wget brew pip pipx ' +
    'check probe version info list show search install uninstall update upgrade ' +
    'docker podman ssh wsl sh bash zsh dash ksh fish pwsh powershell'
  ).split(' ')
)

function overrideInvocation(
  words: string[],
  override: string | undefined,
  shell: AgentStartupShell
): string[] | undefined {
  if (
    !override?.trim() ||
    words[0].startsWith('-') ||
    NON_AGENT_PROGRAMS.has(executableName(words[0]))
  ) {
    return undefined
  }
  const parsed = tokenizeStartupCommand(extractAgentLaunchCommand(override.trim()), shell)
  if (!parsed.ok) {
    return undefined
  }
  const expected = agentInvocationTokens(parsed.tokens)
  if (!expected.length || !expected.every((token, i) => token === words[i])) {
    return undefined
  }
  const separator = expected.indexOf('--')
  const child = expected.findIndex((arg, i) => i > 0 && recognizeAgentProcess(arg))
  if (child !== -1 && (separator === -1 || child < separator)) {
    // For a matching custom command, the child must be the program, never an option value.
    return child === 1 || (child === 2 && ['exec', 'launch', 'run'].includes(expected[1]))
      ? words.slice(child)
      : undefined
  }
  if (separator !== -1 && expected[separator + 1]) {
    if (
      !recognizeAgentProcess(expected[separator + 1]) ||
      expected.slice(1, separator).some((arg) => ['--help', '--version', '-h', '-V'].includes(arg))
    ) {
      return undefined
    }
    return words.slice(separator + 1)
  }
  return words
}

export function hookCommandTokens(invocation: string, shell: AgentStartupShell) {
  const parsed = tokenizeStartupCommand(invocation, shell)
  if (!parsed.ok) {
    return []
  }
  // A launcher can consume its own separator and forward the next word as an agent subcommand.
  const separator = parsed.tokens.indexOf('--')
  const direct =
    separator !== -1 && recognizeAgentProcess(parsed.tokens[envProgramIndex(parsed.tokens)] ?? '')
  // Substitution can supply a headless subcommand. Never expand a user's command to find out.
  for (const [index, span] of parsed.spans.entries()) {
    const token = parsed.tokens[index]
    if (index === separator && direct) {
      break
    }
    if (!span.shellExpands) {
      continue
    }
    const word = invocation.slice(span.start, span.end)
    if (/\$\(|`/.test(word)) {
      return []
    }
    const previous = parsed.tokens[index - 1]
    if (
      /^(?:\$|%)/.test(token) &&
      !(index === 0 && /[/\\]/.test(token) && recognizeAgentProcess(token)) &&
      !(word.startsWith('"') && ['-m', '--model'].includes(previous)) &&
      !(
        ['--mcp-config', '--settings', '--add-dir', '--plugin-dir'].includes(previous) &&
        /^(?:\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)[/\\][^$%]+$/i.test(token)
      )
    ) {
      return []
    }
  }
  return parsed.tokens
}

export function matchingHookInvocation(
  {
    program: recognized,
    tokens,
    override,
    shell
  }: { program?: TerminalAgent; tokens: string[]; override?: string; shell: AgentStartupShell },
  programIndex: number,
  target: AgentHookWriteTarget
): string[] | undefined {
  let words = agentInvocationTokens(tokens, programIndex)
  if (!words[0]) {
    return undefined
  }
  let program = recognized ?? recognizeAgentProcess(words[0])?.agent
  // Process recognition also matches arbitrary codex-* and grok-* names in process tables.
  const name = executableName(words[0])
  if (
    !program ||
    (name.startsWith('codex-') && !CODEX_NATIVE_BASENAME.test(name)) ||
    (name.startsWith('grok-') && !/^grok-(?:cli$|\d|linux-|darwin-|win32-)/.test(name))
  ) {
    const configured = overrideInvocation(words, override, shell)
    if (!configured) {
      return undefined
    }
    words = configured
    program = recognizeAgentProcess(words[0])?.agent
  }
  if (
    (program && normalizeAgentHookWriteTarget(program) !== target) ||
    (program === 'claude-agent-teams' && words[1]?.toLowerCase() !== 'claude-teams') ||
    (program === 'qoder' &&
      executableName(words[0]) === 'qoder' &&
      words[1] &&
      !words[1].startsWith('-'))
  ) {
    return undefined
  }
  return words
}
