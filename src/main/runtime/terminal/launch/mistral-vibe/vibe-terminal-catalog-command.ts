import { realpath } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { extractLeadingEnvAssignments } from '../../../../../shared/shell/launch/command-environment'
import {
  pathEnvRelativeTo,
  stripWindowsPathQuotes
} from '../../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveCommandOnLocalPath } from '../../../../command-path/command-path-resolver'
import { resolvePathEnvKey } from '../../../../pty/environment/windows-path-segment-merge'
import { OrchestrationError } from '../../../orchestration/orchestration-error'

function unsupportedCommand(): never {
  throw new OrchestrationError(
    'capability_unsupported',
    'To verify Mistral Vibe launch options, configure a direct vibe command with literal environment values.'
  )
}

function parseVibeTerminalCommand(command: string, shell: AgentStartupShell) {
  const windows = process.platform === 'win32'
  const source = shell === 'powershell' ? command.trim().replace(/^&\s+/, '') : command.trim()
  const parsed = tokenizeStartupCommand(source, shell, { rejectExpansions: true })
  if (
    !parsed.ok ||
    /[\0\n\r]/.test(command) ||
    parsed.spans.some((span) => span.divergesFromShell || span.unquotedShellSyntax)
  ) {
    return unsupportedCommand()
  }
  const { env, rest } = extractLeadingEnvAssignments(parsed.tokens)
  const assignmentCount = parsed.tokens.length - rest.length
  if (
    (env && shell !== 'posix') ||
    parsed.spans
      .slice(0, assignmentCount)
      .some(({ start }) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(source.slice(start))) ||
    rest.length !== 1
  ) {
    return unsupportedCommand()
  }
  const program = rest[0]
  // PowerShell resolves a home-relative command path even when its argument is a literal string.
  if (shell === 'powershell' && /^~[\\/]/.test(program)) {
    return unsupportedCommand()
  }
  const name = basename(program)
  if (!(windows ? /^(?:mistral-)?vibe(?:\.exe)?$/i : /^(?:mistral-)?vibe$/).test(name)) {
    return unsupportedCommand()
  }
  return { program, env }
}

export async function resolveVibeTerminalCatalogCommand(options: {
  override?: string
  shell?: AgentStartupShell
  accountEnv: Record<string, string>
  cwd?: string
  signal?: AbortSignal
}) {
  const { override, accountEnv, cwd, signal } = options
  const configured = override
    ? parseVibeTerminalCommand(override, resolveStartupShell(process.platform, options.shell))
    : undefined
  const env = { ...accountEnv, ...configured?.env }
  const pathKey = resolvePathEnvKey(env, process.platform)
  const program = configured?.program ?? 'vibe'
  const hasDirectory = program !== basename(program)
  const paths = env[pathKey] ?? ''
  if (
    !cwd &&
    !isAbsolute(program) &&
    (hasDirectory ||
      paths
        .split(delimiter)
        .some(
          (part) => !isAbsolute(process.platform === 'win32' ? stripWindowsPathQuotes(part) : part)
        ))
  ) {
    return null
  }
  const lookupEnv = cwd ? { ...env, [pathKey]: pathEnvRelativeTo(paths, cwd) } : env
  const terminal = await resolveCommandOnLocalPath(
    hasDirectory && cwd ? resolve(cwd, program) : program,
    { env: lookupEnv }
  )
  const findSibling = (binary: string) =>
    resolveCommandOnLocalPath(join(dirname(binary), 'vibe-app-server'), { env })
  let command = terminal && (await findSibling(terminal))
  if (terminal && !command) {
    const target = await realpath(terminal).catch(() => null)
    if (target && dirname(target) !== dirname(terminal)) {
      command = await findSibling(target)
    }
  }
  signal?.throwIfAborted()
  if (!command) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'Install vibe-app-server alongside the selected Vibe terminal command to verify launch options.'
    )
  }
  return { command, env }
}
