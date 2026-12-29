import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '#shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  extractAgentLaunchCommand,
  recognizeAgentLaunchCommand
} from '#shared/agent-launch/startup/agent-command-line-intent'
import {
  finalOverrideCommand,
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
import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import { ENV_VALUE_FLAGS } from '#shared/shell/launch/command-environment'
import { envProgramIndex } from '#shared/shell/command-resolution/env-program-index'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { resolveLocalWindowsAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  hookCommandTokens,
  matchingHookInvocation,
  unwrapHookLauncher
} from './agent-hook-launch-argv'
import { isHookStartupQuitting, pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { captureAgentHookLaunch } from './agent-hook-launch-state'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { pendingLoginShellAgentHomes } from './agent-home-login-shell'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { isInteractiveHookCommand } from './interactive-agent-command'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type LaunchHookSettings = Parameters<typeof installManagedAgentHooks>[0] | undefined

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
  shellPath?: string,
  override?: string
) {
  const shell =
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: false,
      terminalWindowsShell: shellPath
    }) ?? 'posix'
  const outer = unwrapAgentCommandSlice(startup, shell)
  let codexHome = outer.codexHome
  let launch = extractAgentLaunchCommand(startup.slice(outer.start, outer.end))
  let configuredSetup = false
  if (override) {
    const span = unwrapAgentCommandSlice(override, shell)
    const expected = extractAgentLaunchCommand(override.slice(span.start, span.end))
    if (
      launch === expected ||
      (launch.startsWith(expected) && /^[ \t]/.test(launch[expected.length]))
    ) {
      configuredSetup = true
      const last = /[;&]/.test(expected) ? finalOverrideCommand(expected, shell) : undefined
      if (last) {
        const tail = last + launch.slice(expected.length)
        const inner = unwrapAgentCommandSlice(tail, shell)
        if (inner.codexHome !== undefined) {
          codexHome = inner.codexHome
        } else if (planned === 'codex' && /\bCODEX_HOME\b/i.test(expected.slice(0, -last.length))) {
          // An opaque setup command can change the account before Codex runs.
          return undefined
        }
        launch = extractAgentLaunchCommand(tail.slice(inner.start, inner.end))
        override = last
      }
    }
  }
  const query =
    planned === 'hermes' && env?.[ORCA_HERMES_STARTUP_QUERY_ENV]
      ? unwrapHermesStartupQuery(launch)
      : undefined
  let invocation =
    (!planned || planned === 'omp') && isFreshOmpLaunchCommand(launch)
      ? launch
      : foregroundAgentCommand(
          extractAgentLaunchCommand(query ?? unwrapCodexStartupImageCommand(launch)),
          shell
        )
  if (shell === 'posix') {
    invocation = invocation.replace(/^(?:exec|command)[ \t]+(?:--[ \t]+)?/, '')
  }
  // Orca's own guards include shell expansions for the draft or prompt.
  const tokens =
    query || isFreshOmpLaunchCommand(invocation)
      ? tokenizeCommandLine(invocation)
      : hookCommandTokens(invocation, shell)
  const index = envProgramIndex(tokens)
  const child = unwrapHookLauncher(tokens, index, configuredSetup, planned)
  if (child) {
    const executable = child[envProgramIndex(child)]
    return {
      program: executable ? recognizeAgentProcess(executable)?.agent : undefined,
      tokens: child,
      codexHome: codexHomeOverride(tokens, index, codexHome),
      shell
    }
  }
  // Decide interactivity once, after the shell parser has separated prompts from options.
  const program = recognizeAgentLaunchCommand(invocation, { includeHeadlessOneShot: true })?.agent
  return { program, tokens, codexHome, override, shell }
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
  const resolved = resolveHookInvocation(
    launchAgent,
    startup,
    env,
    shellPath,
    launchAgent && getSettings?.()?.agentCmdOverrides?.[launchAgent]?.trim()
  )
  if (!resolved) {
    return undefined
  }
  const { program, tokens, codexHome } = resolved
  const programIndex = envProgramIndex(tokens)
  const planned =
    launchAgent ??
    program ??
    (programIndex > 0 ? recognizeAgentProcess(tokens[programIndex])?.agent : undefined)
  const target = planned && normalizeAgentHookWriteTarget(planned)
  if (!planned || !target || !isTuiAgent(planned)) {
    return undefined
  }
  const words = matchingHookInvocation(resolved, programIndex, target)
  if (!words || !isInteractiveHookCommand(target, words)) {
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
