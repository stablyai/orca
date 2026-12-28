import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '#shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  extractAgentLaunchCommand,
  recognizeAgentLaunchCommand
} from '#shared/agent-launch/startup/agent-command-line-intent'
import {
  foregroundAgentCommand,
  unwrapAgentCommandSlice
} from '#shared/agent-launch/startup/agent-command-setup-prefix'
import { unwrapCodexStartupImageCommand } from '#shared/agent-launch/startup/codex-startup-image-command'
import { parseHermesProfileFlag } from '#shared/agent-launch/startup/hermes-profile-flag'
import {
  ORCA_HERMES_STARTUP_QUERY_ENV,
  unwrapHermesStartupQuery
} from '#shared/agent-launch/startup/hermes-startup-query'
import { isFreshOmpLaunchCommand } from '#shared/agent-launch/startup/omp-fresh-launch'
import {
  isSequencedAgentStartup,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import {
  scanInterpreterArgv,
  tokenizeCommandLine
} from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import { ENV_VALUE_FLAGS } from '#shared/shell/launch/command-environment'
import { envProgramIndex } from '#shared/shell/command-resolution/env-program-index'
import { getCommandTokenPathBasename } from '#shared/shell/command-resolution/command-token-scanner'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { resolveLocalWindowsAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CODEX_NATIVE_BASENAME } from '../../codex/structured/launch/codex-cli-static-wrappers'
import { resolveLaunchCommandPaneAgent } from '../../runtime/terminal/launch/runtime-agent-launch-resolution'
import { isHookStartupQuitting, pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { captureAgentHookLaunch } from './agent-hook-launch-state'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { pendingLoginShellAgentHomes } from './agent-home-login-shell'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { isInteractiveHookCommand } from './interactive-agent-command'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type LaunchHookSettings = Parameters<typeof installManagedAgentHooks>[0] | undefined

function executableName(token: string): string {
  return getCommandTokenPathBasename(token)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')
}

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

function afterRunnerOptions(tokens: readonly string[], index: number): number {
  while (tokens[index]?.startsWith('-')) {
    const token = tokens[index]
    if (RUNNER_SWITCHES.includes(token)) {
      index++
    } else if (RUNNER_OPTIONS.includes(token.split('=', 1)[0])) {
      index += token.includes('=') ? 1 : 2
    } else {
      break
    }
  }
  return index
}

function agentInvocationTokens(tokens: string[], index = envProgramIndex(tokens)): string[] {
  if (tokens[index] === 'command' || tokens[index] === 'exec') {
    index++
  }
  const name = executableName(tokens[index] ?? '')
  const directRunner = name === 'npx' || name === 'bunx'
  const runnerCommand = afterRunnerOptions(tokens, index + 1)
  if (name === 'direnv' && tokens[index + 1] === 'exec') {
    index += 3
  } else if (
    directRunner ||
    (['npm', 'pnpm', 'yarn', 'bun', 'mise', 'uv'].includes(name) &&
      ['exec', 'dlx', 'x', 'run'].includes(tokens[runnerCommand]))
  ) {
    index = directRunner ? runnerCommand : afterRunnerOptions(tokens, runnerCommand + 1)
    // A launcher's separator belongs to it, e.g. mise exec node@24 -- codex.
    if (name === 'mise') {
      const separator = tokens.indexOf('--', index)
      if (separator !== -1) {
        index = separator
      }
    }
    if (tokens[index] === '--') {
      index++
    } else if (name === 'npm') {
      // npm consumes its first separator even after the binary name (`npm exec codex -- exec`).
      const separator = tokens.indexOf('--', index)
      if (separator !== -1) {
        tokens.splice(separator, 1)
      }
    }
    const pkg = tokens[index]?.replace(/@[^/@]+$/, '')
    if (pkg) {
      tokens[index] = pkg === '@anthropic-ai/claude-code' ? 'claude' : pkg
    }
  }
  const program = tokens.slice(index)
  const entry = scanInterpreterArgv(program, executableName(program[0] ?? ''))
  if (entry && 'index' in entry) {
    program[entry.index] = entry.token.replace(/\.(?:[mc]?js|pyw?)$/i, '')
    return program.slice(entry.index)
  }
  return program
}

function overrideInvocation(words: string[], override: string | undefined): string[] | undefined {
  if (!override?.trim()) {
    return undefined
  }
  const expected = agentInvocationTokens(
    tokenizeCommandLine(extractAgentLaunchCommand(override.trim()))
  )
  if (!expected.length || !expected.every((token, i) => token === words[i])) {
    return undefined
  }
  const separator = expected.indexOf('--')
  return separator !== -1 && expected[separator + 1] ? words.slice(separator + 1) : words
}

// An env wrapper can override the shell prefix or explicitly select the system account.
function codexHomeOverride(tokens: string[], end: number, home?: string | null) {
  for (let i = 0; i < end; i++) {
    const token = tokens[i]
    if (token.startsWith('CODEX_HOME=')) {
      home = token.slice('CODEX_HOME='.length)
    } else if (ENV_VALUE_FLAGS.has(token)) {
      const value = tokens[++i]
      if ((token === '-u' || token === '--unset') && value === 'CODEX_HOME') {
        home = null
      }
    } else if (
      ['-i', '--ignore-environment', '-', '-uCODEX_HOME', '--unset=CODEX_HOME'].includes(token)
    ) {
      home = null
    }
  }
  return home
}

function resolveHookInvocation(
  planned: TuiAgent | undefined,
  startup: string,
  env: NodeJS.ProcessEnv | undefined,
  shellPath?: string
) {
  const shell =
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: false,
      terminalWindowsShell: shellPath
    }) ?? 'posix'
  const { start, end, codexHome } = unwrapAgentCommandSlice(startup, shell)
  const launch = extractAgentLaunchCommand(startup.slice(start, end))
  const query =
    planned === 'hermes' && env?.[ORCA_HERMES_STARTUP_QUERY_ENV]
      ? unwrapHermesStartupQuery(launch)
      : undefined
  const invocation =
    (!planned || planned === 'omp') && isFreshOmpLaunchCommand(launch)
      ? launch
      : foregroundAgentCommand(
          extractAgentLaunchCommand(query ?? unwrapCodexStartupImageCommand(launch)),
          shell
        )
  return { invocation, codexHome }
}

/** An explicit terminal create/split command can start an agent without a host launch plan. */
export function terminalHookLaunch(
  launchAgent: TuiAgent | undefined,
  command: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
  shellPath?: string,
  getSettings?: () => LaunchHookSettings
): { agent: TuiAgent; hermesProfile?: string | null; codexHome?: string | null } | undefined {
  const startup = (
    launchAgent && isSequencedAgentStartup(command, env)
      ? env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
      : command
  )?.trim()
  // A pane label alone cannot distinguish an agent launch from an empty shell.
  if (!startup) {
    return undefined
  }
  const { invocation, codexHome } = resolveHookInvocation(launchAgent, startup, env, shellPath)
  const planned = launchAgent ?? resolveLaunchCommandPaneAgent(invocation)
  const target = planned && normalizeAgentHookWriteTarget(planned)
  if (!planned || !target) {
    return undefined
  }
  const tokens = tokenizeCommandLine(invocation)
  const programIndex = envProgramIndex(tokens)
  let words = agentInvocationTokens(tokens, programIndex)
  if (!words.length) {
    return undefined
  }
  let program =
    recognizeAgentLaunchCommand(invocation, { includeHeadlessOneShot: true })?.agent ??
    recognizeAgentProcess(words[0])?.agent
  // Process recognition also matches arbitrary codex-* and grok-* names in process tables.
  const name = executableName(words[0])
  if (
    !program ||
    (name.startsWith('codex-') && !CODEX_NATIVE_BASENAME.test(name)) ||
    (name.startsWith('grok-') && !/^grok-(?:cli$|\d|linux-|darwin-|win32-)/.test(name))
  ) {
    const configured = overrideInvocation(words, getSettings?.()?.agentCmdOverrides?.[planned])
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
  if (!isInteractiveHookCommand(target, words)) {
    return undefined
  }
  if (planned === 'codex') {
    const home = codexHomeOverride(tokens, programIndex, codexHome)
    return { agent: planned, ...(home !== undefined && { codexHome: home }) }
  }
  if (planned === 'hermes') {
    try {
      return { agent: planned, hermesProfile: parseHermesProfileFlag(words.slice(1)) }
    } catch {
      return undefined
    }
  }
  return { agent: planned }
}

async function installForTerminal(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget,
  isCurrent: () => boolean,
  hermesProfile?: string | null
): Promise<void> {
  try {
    if (agent === 'grok' || agent === 'kiro') {
      await pendingLoginShellAgentHomes()
    }
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    const settings = getSettings()
    if (!settings || !isCurrent()) {
      return
    }
    await installManagedAgentHooks(settings, {
      agents: [agent],
      hermesProfile,
      probeHelper: true,
      claudeProfile: agent === 'claude' ? getClaudeProfileRouter() : undefined,
      shouldHydrateShellPath: hasAppEnvironment() && getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () =>
        isCurrent() &&
        !isHookStartupQuitting() &&
        isAgentStatusHooksEnabledForAgent(getSettings(), agent)
    })
  } catch (error) {
    console.warn('[agent-hooks] failed to install managed hooks for agent launch:', error)
  }
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings,
  launchAgent: TuiAgent,
  hermesProfile?: string | null
): Promise<void> {
  const agent = normalizeAgentHookWriteTarget(launchAgent)
  // Codex prepares the selected home separately. Plugins are scoped by the PTY environment.
  if (!agent || agent === 'codex' || !isManagedAgentHookTarget(agent)) {
    return
  }
  const isCurrent = captureAgentHookLaunch(agent)
  await pendingAgentHookBirthProof()
  if (!isAgentStatusHooksEnabledForAgent(getSettings(), launchAgent)) {
    return
  }
  // A slow CLI or profile check can finish after launch, still serialized with any later opt-out.
  const ready = await withTimeoutResult(
    installForTerminal(getSettings, agent, isCurrent, hermesProfile),
    3_000
  )
  if (!ready.ok) {
    console.warn(
      `[agent-hooks] ${agent} hook setup is still running after 3s. This session may miss live status.`
    )
  }
}
