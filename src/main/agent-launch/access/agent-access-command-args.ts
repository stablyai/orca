import { isAbsolute, resolve } from 'node:path'
import {
  extractAgentLaunchCommand,
  recognizeAgentLaunchCommand
} from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-executable-args'
import { unwrapCodexStartupImageCommand } from '../../../shared/agent-launch/startup/codex-startup-image-command'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { scanInterpreterArgv } from '../../../shared/agent-status/process/agent-command-line-entrypoint'
import { codexCommandDirectory } from './codex-command-working-directory'
import { ProjectAgentAccessError } from './project-agent-access-error'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

type CommandContext = {
  command: string | undefined
  args: readonly string[] | null
  env: Readonly<NodeJS.ProcessEnv>
  cwd: string | undefined
  scopeCwds: readonly string[]
}

const POSIX_LAUNCHER = /^(?:command|exec|env)[ \t]+(?:--[ \t]+)?/

function assertCommandUnwrapPass(pass: number): void {
  if (pass >= 64) {
    throw new ProjectAgentAccessError('Agent access: launcher nesting could not be verified.')
  }
}

/** Identity parsing may fail while a known managed launcher still identifies the agent. */
export function agentAccessCommandAgent(
  command: string | undefined,
  shell: AgentStartupShell = resolveStartupShell(process.platform)
) {
  let rest = extractAgentLaunchCommand(command ?? '').trimStart()
  for (let pass = 0; rest; pass += 1) {
    assertCommandUnwrapPass(pass)
    const slice = unwrapAgentCommandSlice(rest, shell)
    const unwrapped = extractAgentLaunchCommand(
      unwrapCodexStartupImageCommand(rest.slice(slice.start, slice.end))
    ).trimStart()
    const next = shell === 'posix' ? unwrapped.replace(POSIX_LAUNCHER, '') : unwrapped
    if (next === rest) {
      break
    }
    rest = next
  }
  return recognizeAgentLaunchCommand(rest, { includeHeadlessOneShot: true })?.agent
}

function staticWord(source: string, shell: AgentStartupShell, semicolon = false) {
  let quote: "'" | '"' | null = null
  let end = 0
  const escape = shell === 'posix' ? '\\' : shell === 'powershell' ? '`' : '^'
  for (; end < source.length; end += 1) {
    const ch = source[end]
    if (quote === null && (/\s/.test(ch) || (semicolon && ch === ';'))) {
      break
    }
    if (shell === 'cmd' && /[%!]/.test(ch)) {
      return null
    }
    if (shell === 'powershell' && quote === null && ch === '@') {
      return null
    }
    if (
      ch === escape &&
      quote !== "'" &&
      !(shell === 'cmd' && quote === '"') &&
      end + 1 < source.length
    ) {
      end += 1
      continue
    }
    if (ch === quote) {
      if (shell !== 'posix' && source[end + 1] === quote) {
        end += 1
      } else {
        quote = null
      }
    } else if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch
    } else if (
      shell !== 'cmd' &&
      quote !== "'" &&
      (ch === '$' || ch === '`' || (ch === '~' && (end === 0 || source[end - 1] === '=')))
    ) {
      return null
    }
  }
  const raw = source.slice(0, end)
  const parsed = tokenizeStartupCommand(raw, shell)
  return parsed.ok &&
    parsed.tokens.length === 1 &&
    !parsed.spans[0].divergesFromShell &&
    !parsed.spans[0].unquotedShellSyntax
    ? { value: parsed.tokens[0], end }
    : null
}

function setupEnvironment(
  prefix: string,
  shell: AgentStartupShell,
  env: NodeJS.ProcessEnv
): boolean {
  let rest = prefix
  while (rest) {
    rest = rest.trimStart()
    const unset =
      shell === 'posix'
        ? /^env((?:[ \t]+-u[ \t]+[A-Za-z_][A-Za-z0-9_]*)+)[ \t]+/.exec(rest)
        : shell === 'powershell'
          ? /^Remove-Item[ \t]+Env:([A-Za-z_][A-Za-z0-9_]*)[ \t]+-ErrorAction[ \t]+SilentlyContinue;[ \t]+/.exec(
              rest
            )
          : null
    if (unset) {
      const keys =
        shell === 'posix'
          ? unset[1]
              .trim()
              .split(/[ \t]+/)
              .filter((_, i) => i % 2)
          : [unset[1]]
      for (const key of keys) {
        delete env[process.platform === 'win32' ? key.toUpperCase() : key]
      }
      rest = rest.slice(unset[0].length)
      continue
    }
    const cd =
      shell === 'posix'
        ? /^cd[ \t]+/.exec(rest)
        : shell === 'powershell'
          ? /^Set-Location[ \t]+-LiteralPath[ \t]+/.exec(rest)
          : /^cd[ \t]+\/d[ \t]+/i.exec(rest)
    const set =
      shell === 'powershell'
        ? /^\$env:([A-Za-z_][A-Za-z0-9_]*)=/.exec(rest)
        : shell === 'cmd'
          ? /^set[ \t]+/i.exec(rest)
          : null
    const word = staticWord(
      rest.slice(cd?.[0].length ?? set?.[0].length ?? 0),
      shell,
      shell === 'powershell'
    )
    if (!word) {
      return false
    }
    const tail = rest.slice((cd?.[0].length ?? set?.[0].length ?? 0) + word.end)
    const separator =
      cd || shell !== 'posix'
        ? (shell === 'powershell' ? /^;[ \t]+/ : /^[ \t]+&&?[ \t]+/).exec(tail)
        : /^[ \t]+/.exec(tail)
    if (!separator) {
      return false
    }
    if (!cd) {
      const assignment =
        shell === 'powershell'
          ? [set?.[1], word.value]
          : /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(word.value)?.slice(1)
      if (!assignment?.[0]) {
        return false
      }
      const key = process.platform === 'win32' ? assignment[0].toUpperCase() : assignment[0]
      if (shell === 'cmd' && assignment[1] === '') {
        delete env[key]
      } else {
        Object.defineProperty(env, key, {
          value: assignment[1],
          enumerable: true,
          configurable: true,
          writable: true
        })
      }
    }
    rest = tail.slice(separator[0].length)
  }
  return true
}

/** Only literal, known launch setup may change the identity or configuration being checked. */
export function agentAccessCommandContext(
  command: string | undefined,
  inputEnv: Readonly<NodeJS.ProcessEnv>,
  cwd: string | undefined,
  shell: AgentStartupShell = resolveStartupShell(process.platform)
): CommandContext | null {
  if (!command) {
    return { command, args: [], env: inputEnv, cwd, scopeCwds: [] }
  }
  let rest = extractAgentLaunchCommand(command).trimStart()
  const normalized = normalizeAgentAccessEnvironment(inputEnv)
  if (!normalized) {
    return null
  }
  const env = { ...normalized }
  const scopeCwds: string[] = []
  for (let pass = 0; rest; pass += 1) {
    assertCommandUnwrapPass(pass)
    const unwrapped = unwrapCodexStartupImageCommand(rest)
    if (unwrapped !== rest) {
      rest = extractAgentLaunchCommand(unwrapped).trimStart()
      continue
    }
    const slice = unwrapAgentCommandSlice(rest, shell)
    if (slice.unsafeSetupDir || !setupEnvironment(rest.slice(0, slice.start), shell, env)) {
      return null
    }
    for (const dir of slice.setupDirs) {
      // A shell can set CDPATH after admission. Only explicit paths bypass its directory search.
      if (shell === 'posix' && !isAbsolute(dir) && !/^\.\.?(?:\/|$)/.test(dir)) {
        return null
      }
      cwd = resolve(cwd ?? process.cwd(), dir)
      scopeCwds.push(cwd)
    }
    rest = rest.slice(slice.start, slice.end)
    const launcher = shell === 'posix' && POSIX_LAUNCHER.exec(rest)
    if (launcher) {
      rest = rest.slice(launcher[0].length)
      if (rest.startsWith('-')) {
        return null
      }
      continue
    }
    if (slice.start === 0) {
      break
    }
    rest = extractAgentLaunchCommand(rest).trimStart()
  }
  const parsed = tokenizeStartupCommand(rest, shell)
  if (!parsed.ok || !parsed.tokens.length) {
    return { command: rest, args: null, env, cwd, scopeCwds }
  }
  const staticArgs = parsed.spans.map(
    (span, index) =>
      Boolean(staticWord(rest.slice(span.start, span.end), shell)) &&
      !(shell === 'powershell' && rest.slice(span.start, span.end) === '--%') &&
      /^[ \t]*$/.test(rest.slice(index === 0 ? 0 : parsed.spans[index - 1].end, span.start))
  )
  const staticCommand =
    staticArgs.every(Boolean) && /^[ \t]*$/.test(rest.slice(parsed.spans.at(-1)?.end ?? 0))
  if (
    (env[CLAUDE_PROFILE_POINTER_ENV] !== normalized[CLAUDE_PROFILE_POINTER_ENV] &&
      env[CLAUDE_PROFILE_POINTER_ENV] !== undefined &&
      env[CLAUDE_PROFILE_POINTER_ENV] !== '/dev/null') ||
    [CLAUDE_INJECTED_CONFIG_DIR_ENV, CLAUDE_USER_CONFIG_DIR_ENV].some(
      (key) => env[key] !== normalized[key]
    )
  ) {
    return null
  }
  const executable =
    parsed.tokens[0]
      .split(/[\\/]/)
      .at(-1)
      ?.toLowerCase()
      .replace(/\.(?:exe|cmd|bat|ps1)$/, '') ?? ''
  const entrypoint = scanInterpreterArgv(parsed.tokens, executable)
  const argsIndex = recognizeAgentProcess(parsed.tokens[0])
    ? 1
    : entrypoint && 'index' in entrypoint
      ? entrypoint.index + 1
      : 0
  const args = parsed.tokens.slice(argsIndex)
  const directory =
    recognizeAgentLaunchCommand(rest, { includeHeadlessOneShot: true })?.agent === 'codex'
      ? codexCommandDirectory(args, staticArgs.slice(argsIndex), cwd)
      : { cwd, known: true }
  if (directory.cwd !== cwd && directory.cwd !== undefined) {
    scopeCwds.push(directory.cwd)
  }
  cwd = directory.cwd
  if (env[CLAUDE_PROFILE_POINTER_ENV] === '/dev/null') {
    const dir = env.CLAUDE_CONFIG_DIR
    const own = env[CLAUDE_USER_CONFIG_DIR_ENV]
    const explicit =
      dir &&
      dir !== env[CLAUDE_INJECTED_CONFIG_DIR_ENV] &&
      (!own || dir.replace(/\/+$/, '') !== own.replace(/\/+$/, ''))
    if (!explicit) {
      delete env[CLAUDE_INJECTED_CONFIG_DIR_ENV]
      if (dir && own) {
        env.CLAUDE_CONFIG_DIR = own
      } else {
        delete env.CLAUDE_CONFIG_DIR
      }
    }
  }
  return {
    command: rest,
    args: staticCommand && directory.known ? args : null,
    env,
    cwd,
    scopeCwds
  }
}
