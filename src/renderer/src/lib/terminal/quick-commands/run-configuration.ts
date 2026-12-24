import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'

export const scriptRuntimes = ['node', 'python3', 'python'] as const

export type RunConfiguration = {
  runtime: (typeof scriptRuntimes)[number]
  program: string
  args: string
}

export function parseScriptArguments(args: string): string[] | null {
  const tail = args.trim()
  if (tail && !/^(?: +(?:[\p{L}\p{N}_.:/@,=+-]+|"[\p{L}\p{N}_.:/@,=+ -]*"))+$/u.test(` ${tail}`)) {
    return null
  }
  return tail.match(/"[^"]*"|[^ ]+/g)?.map((arg) => arg.replace(/^"|"$/g, '')) ?? []
}

// Keep the saved form a plain quick command that older hosts and mobile can run.
export function buildRunCommands({ runtime, program, args }: RunConfiguration) {
  if (!/^[\p{L}\p{N}_.:/\\][\p{L}\p{N}_.:/\\ +@-]*$/u.test(program)) {
    return null
  }
  if (!(runtime === 'node' ? /\.[cm]?js$/i : /\.py$/i).test(program)) {
    return null
  }
  if (!parseScriptArguments(args)) {
    return null
  }
  const script = /[ \\]/.test(program) ? `"${program}"` : program
  // PowerShell treats an unquoted leading @ as splatting.
  const tail = args
    .trim()
    .replace(/"[^"]*"|[^ ]+/g, (arg) => (arg.startsWith('@') ? `"${arg}"` : arg))
  const target = tail ? `${script} ${tail}` : script
  const run = `${runtime} ${target}`
  const debug =
    runtime === 'node' ? `node inspect --port=0 ${target}` : `${runtime} -m pdb ${target}`
  return debug.length <= MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH ? { run, debug } : null
}

export function parseRunConfiguration(command: string) {
  const match = /^(node|python3?) (?:"([^"]+)"|([^ "]+))(?: (.+))?$/.exec(command)
  if (!match) {
    return null
  }
  const runtime = match[1]
  if (runtime !== 'node' && runtime !== 'python' && runtime !== 'python3') {
    return null
  }
  const config = {
    runtime,
    program: match[2] ?? match[3],
    args: match[4] ?? ''
  } satisfies RunConfiguration
  const commands = buildRunCommands(config)
  return commands?.run === command ? { config, debug: commands.debug } : null
}

export function getDebugQuickCommand(command: TerminalQuickCommand) {
  if (command.action === 'agent-prompt') {
    return null
  }
  const parsed = parseRunConfiguration(command.command)
  return parsed ? { ...command, command: parsed.debug } : null
}
