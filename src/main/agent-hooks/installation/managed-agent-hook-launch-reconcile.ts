import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'
import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { prepareLocalHookChoice } from './first-cli-launch-hook-notice'
import {
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import { unwrapAgentCommandSlice } from '#shared/agent-launch/startup/agent-command-setup-prefix'
import { ORCA_HERMES_STARTUP_QUERY_ENV } from '#shared/agent-launch/startup/hermes-startup-query'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import {
  extractAgentLaunchCommand,
  recognizeAgentLaunchCommand
} from '#shared/agent-launch/startup/agent-command-line-intent'

type LaunchHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

const pendingByAgent = new Map<AgentHookTarget, Promise<void>>()

async function installForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget
): Promise<void> {
  try {
    const shouldHydrateShellPath = hasAppEnvironment() && getAppEnvironment().isPackaged()
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    const [status] = await installManagedAgentHooks(getSettings(), {
      probeHelper: agent === 'claude',
      agents: [agent],
      shouldHydrateShellPath,
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (candidate) => isAgentStatusHooksEnabledForAgent(getSettings(), candidate)
    })
    // A malformed default home must not block an independent managed profile.
    if (
      agent === 'claude' &&
      status &&
      status.state !== 'skipped' &&
      isAgentStatusHooksEnabledForAgent(getSettings(), agent)
    ) {
      const { getClaudeProfileRouter } =
        await import('../../claude-accounts/profiles/routing/claude-profile-installed-router')
      await getClaudeProfileRouter()?.prepareTerminalHooks()
    }
  } catch (error) {
    console.warn('[agent-hooks] failed to install managed hooks for agent launch:', error)
  }
}

// Only a terminal planned for this agent can authorize setup. Never infer it from a shell script.
export function terminalHookAgent(
  agent: TuiAgent | undefined,
  launchCommand: string | undefined,
  env: NodeJS.ProcessEnv | undefined
): TuiAgent | undefined {
  if (!agent || !launchCommand?.trim()) {
    return
  }
  const target = normalizeAgentHookWriteTarget(agent)
  if (!target) {
    return
  }
  const planned = env?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
    ? (resolveSetupAgentSequenceLaunchCommand(env, launchCommand) ?? launchCommand)
    : launchCommand
  let command = extractAgentLaunchCommand(planned)
  for (const shell of ['posix', 'powershell', 'cmd'] as const) {
    const { start, end, unsafeSetupDir } = unwrapAgentCommandSlice(command, shell)
    if (start && !unsafeSetupDir) {
      command = extractAgentLaunchCommand(command.slice(start, end))
      break
    }
  }
  if (
    target === 'hermes' &&
    env?.[ORCA_HERMES_STARTUP_QUERY_ENV] &&
    (command.startsWith('sh -c ') ||
      command.startsWith('powershell.exe -NoProfile -EncodedCommand '))
  ) {
    return target
  }
  const args = tokenizeCommandLine(command).slice(1)
  const login = agentSessionSetupFor(target)?.loginCommand.slice(1)
  if (login?.length && login.every((word, i) => word === args[i])) {
    return
  }
  if (args.some((arg) => ['--version', '-V', '-h', '--help'].includes(arg))) {
    return
  }
  const recognized = recognizeAgentLaunchCommand(command)
  if (!recognized || normalizeAgentHookWriteTarget(recognized.agent) !== target) {
    return
  }
  return target
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings | undefined,
  agent: TuiAgent
): Promise<void> {
  await pendingAgentHookBirthProof()
  await prepareLocalHookChoice(agent)
  const settings = getSettings()
  if (
    !settings ||
    agent === 'codex' ||
    !isManagedAgentHookTarget(agent) ||
    !isAgentStatusHooksEnabledForAgent(settings, agent)
  ) {
    return
  }
  const task =
    pendingByAgent.get(agent) ??
    installForLaunch(() => getSettings() ?? settings, agent).finally(() =>
      pendingByAgent.delete(agent)
    )
  pendingByAgent.set(agent, task)
  await task
}
