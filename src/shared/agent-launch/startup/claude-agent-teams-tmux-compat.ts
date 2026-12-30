import { claudeResumeFolderLaunch, isClaudeLaunchWord } from './claude-resume-folder'
import { isPlainShellWord } from '../../shell/launch/shell-argument-quoting'
import { quoteStartupArg } from './tui-agent-startup-shell'

export type ClaudeAgentTeamsMode = 'off' | 'in-process' | 'native-panes-shim'

/** Where Orca's agent-teams launch points its synthetic TMUX; no tmux server listens there. */
export const CLAUDE_AGENT_TEAMS_TMUX_DIR = '/tmp/orca-claude-agent-teams/'

export type ParsedTmuxCommand = {
  command: string
  args: string[]
}

export type ParsedTmuxArgs = {
  flags: Set<string>
  values: Map<string, string[]>
  positional: string[]
}

const TMUX_FORMAT_VAR_RE = /#\{[^}]+\}/g

export function splitTmuxCommand(argv: string[]): ParsedTmuxCommand {
  const globalValueFlags = new Set(['-L', '-S', '-f'])
  const globalBoolFlags = new Set(['-V', '-v'])

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg === '--') {
      break
    }
    if (!arg.startsWith('-') || arg === '-') {
      return { command: arg.toLowerCase(), args: argv.slice(i + 1) }
    }
    if (globalBoolFlags.has(arg)) {
      return { command: arg, args: [] }
    }
    if (globalValueFlags.has(arg)) {
      i += 1
    }
  }

  throw new Error('tmux shim requires a command')
}

export function parseTmuxArgs(
  args: string[],
  valueFlags: string[],
  boolFlags: string[]
): ParsedTmuxArgs {
  const valueSet = new Set(valueFlags)
  const boolSet = new Set(boolFlags)
  const flags = new Set<string>()
  const values = new Map<string, string[]>()
  const positional: string[] = []
  let pastTerminator = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (pastTerminator) {
      positional.push(arg)
      continue
    }
    if (arg === '--') {
      pastTerminator = true
      continue
    }
    if (!arg.startsWith('-') || arg === '-' || arg.startsWith('--')) {
      positional.push(arg)
      pastTerminator = true
      continue
    }

    const cluster = arg.slice(1)
    let cursor = 0
    let recognized = false
    while (cursor < cluster.length) {
      const flag = `-${cluster[cursor]}`
      if (boolSet.has(flag)) {
        flags.add(flag)
        cursor += 1
        recognized = true
        continue
      }
      if (valueSet.has(flag)) {
        const remainder = cluster.slice(cursor + 1)
        const value = remainder || args[++i] || ''
        values.set(flag, [...(values.get(flag) ?? []), value])
        recognized = true
        cursor = cluster.length
        continue
      }
      recognized = false
      break
    }
    if (!recognized) {
      positional.push(arg)
    }
  }

  return { flags, values, positional }
}

export function tmuxValue(parsed: ParsedTmuxArgs, flag: string): string | undefined {
  return parsed.values.get(flag)?.at(-1)
}

const TMUX_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED_TMUX_ENV_KEYS = new Set(['TMUX', 'TMUX_PANE', 'PATH'])

/** Parses repeated tmux `-e KEY=VALUE` flags while protecting Orca's shim wiring keys. */
export function parseTmuxEnvOverrides(
  entries: readonly string[] | undefined
): Record<string, string> {
  const overrides: Record<string, string> = {}
  for (const entry of entries ?? []) {
    const eq = entry.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = entry.slice(0, eq)
    if (!TMUX_ENV_KEY_RE.test(key)) {
      continue
    }
    const upper = key.toUpperCase()
    if (RESERVED_TMUX_ENV_KEYS.has(upper) || upper.startsWith('ORCA_AGENT_TEAMS_')) {
      continue
    }
    overrides[key] = entry.slice(eq + 1)
  }
  return overrides
}

export function renderTmuxFormat(
  format: string | undefined,
  context: Record<string, string>,
  fallback: string
): string {
  if (!format) {
    return fallback
  }
  let rendered = format
  for (const [key, value] of Object.entries(context)) {
    rendered = rendered.replaceAll(`#{${key}}`, value)
  }
  rendered = rendered.replace(TMUX_FORMAT_VAR_RE, '')
  const trimmed = rendered.trim()
  if (!trimmed) {
    return fallback
  }
  return format.includes('\t') ? rendered : trimmed
}

export function tmuxSendKeysText(tokens: string[], literal: boolean): string {
  if (literal) {
    return tokens.join('')
  }
  let result = ''
  for (const token of tokens) {
    result += tmuxSpecialKeyText(token) ?? token
  }
  return result
}

/** One argument is a shell command; several are tmux's direct (argv) form, so keep their boundaries. */
export function tmuxPaneCommand(positional: readonly string[], platform: NodeJS.Platform): string {
  if (platform === 'win32' || positional.length < 2) {
    return positional.join(' ')
  }
  return positional
    .map((arg) => (isPlainShellWord(arg) ? arg : quoteStartupArg(arg, 'posix')))
    .join(' ')
}

function tmuxSpecialKeyText(token: string): string | null {
  switch (token.toLowerCase()) {
    case 'enter':
    case 'c-m':
    case 'kpenter':
      return '\r'
    case 'tab':
    case 'c-i':
      return '\t'
    case 'space':
      return ' '
    case 'bspace':
    case 'backspace':
      return '\x7f'
    case 'escape':
    case 'esc':
    case 'c-[':
      return '\x1b'
    case 'c-c':
      return '\x03'
    case 'c-d':
      return '\x04'
    case 'c-z':
      return '\x1a'
    case 'c-l':
      return '\x0c'
    default:
      return null
  }
}

/** Where the launch starts behind the folder assignments a resume in its conversation's own Claude
 *  folder carries; 0 otherwise, so any other leading word still keeps a command indirect. */
function claudeLaunchStart(command: string): number {
  const launch = claudeResumeFolderLaunch(command, 'posix')
  return launch?.firstWordIndex === 0 ? launch.claudeStart : 0
}

export function isDirectClaudeCommand(command: string | undefined): boolean {
  const trimmed = command?.trim() ?? ''
  const launch = trimmed.slice(claudeLaunchStart(trimmed))
  if (!launch) {
    return false
  }
  if (/[;&|<>`]/.test(launch)) {
    return false
  }
  const first = launch.match(/^\S+/)?.[0] ?? ''
  return isClaudeLaunchWord(first)
}

function addClaudeTeammateMode(command: string, mode: 'auto' | 'in-process'): string {
  if (/(^|\s)--teammate-mode(?:\s|=|$)/.test(command)) {
    return command
  }
  const start = claudeLaunchStart(command)
  return `${command.slice(0, start)}${command.slice(start).replace(/^(\S+)/, `$1 --teammate-mode ${mode}`)}`
}

export function addClaudeTeammateModeAuto(command: string): string {
  return addClaudeTeammateMode(command, 'auto')
}

export function addClaudeTeammateModeInProcess(command: string): string {
  return addClaudeTeammateMode(command, 'in-process')
}

/** Replaces a recorded `auto`, which would open teammates as separate terminals. */
export function keepClaudeTeammatesInProcess(command: string): string {
  return command.replace(
    /(^|\s)--teammate-mode(=|\s+)auto(?=\s|$)/g,
    '$1--teammate-mode$2in-process'
  )
}

/** Drops the native-pane team a launch recorded: its token is dead and its tmux answers no one. */
export function withoutClaudeTeamEnv<Env extends Record<string, string> | undefined>(
  env: Env
): Env | Record<string, string> {
  if (!env?.ORCA_AGENT_TEAMS_TEAM_ID) {
    return env
  }
  const shimDir = env.ORCA_AGENT_TEAMS_SHIM_DIR
  const inTeamTmux = env.TMUX?.startsWith(CLAUDE_AGENT_TEAMS_TMUX_DIR)
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    const teamOnly =
      key.startsWith('ORCA_AGENT_TEAMS_') ||
      (inTeamTmux && ['TMUX', 'TMUX_PANE', 'TERM'].includes(key))
    if (teamOnly) {
      continue
    }
    kept[key] = key.toUpperCase() === 'PATH' && shimDir ? withoutLeadingDir(value, shimDir) : value
  }
  return kept
}

function withoutLeadingDir(path: string, dir: string): string {
  return [':', ';'].some((separator) => path.startsWith(dir + separator))
    ? path.slice(dir.length + 1)
    : path
}

export function withClaudeTeammatesInProcess<
  Config extends { agentCommand?: string; agentArgs: string; agentEnv: Record<string, string> }
>(config: Config): Config {
  return {
    ...config,
    agentEnv: withoutClaudeTeamEnv(config.agentEnv),
    agentArgs: config.agentArgs && keepClaudeTeammatesInProcess(config.agentArgs),
    ...(config.agentCommand
      ? { agentCommand: keepClaudeTeammatesInProcess(config.agentCommand) }
      : {})
  }
}
