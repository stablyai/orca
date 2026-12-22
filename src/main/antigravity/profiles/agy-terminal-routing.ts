import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { requireAntigravityProfile } from './antigravity-profile-paths'
import { homedir } from 'node:os'
import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-command-setup-prefix'
import { stripAgyHostEnvironment } from '../../../shared/shell/launch/agents/agy-guest-environment'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { startupProgramTokenIndex } from '../../../shared/agent-launch/startup/powershell-call-operator'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { selectedAgyProfile } from './agy-profile-launch'
import { appAgyLauncher } from './agy-headless-launch'
import { usableAgyLauncher } from './agy-worker-path'

export async function installAgyLauncher(
  env: NodeJS.ProcessEnv,
  data?: string,
  launcher?: string | null
) {
  delete env.ORCA_AGY_RESOLVING
  delete env.ORCA_AGY_BINARY
  delete env.ORCA_AGY_UNAVAILABLE
  delete env.ORCA_AGY_PIN
  delete env.ORCA_AGY_LAUNCHER
  delete env.ORCA_AGY_USER_DATA
  if (!agyProfileRoutingEnabled()) {
    return
  }
  data ??= getProfileUserDataPath()
  env.ORCA_AGY_USER_DATA = data
  const path = await usableAgyLauncher(launcher === undefined ? appAgyLauncher(data) : launcher)
  if (path) {
    env.ORCA_AGY_LAUNCHER = path
  } else if (await selectedAgyProfile(data)) {
    env.ORCA_AGY_UNAVAILABLE = '1'
  }
  return data
}

export async function routeAgyTerminal(
  command: string | undefined,
  shell: AgentStartupShell,
  local: boolean,
  env: NodeJS.ProcessEnv,
  args: { launchConfig?: SleepingAgentLaunchConfig; env?: NodeJS.ProcessEnv } = {}
) {
  if (!local) {
    stripAgyHostEnvironment(env, { ...args.launchConfig?.agentEnv, ...args.env })
    return command
  }
  const data = await installAgyLauncher(env)
  if (!data) {
    return command
  }
  return command && pinAgyCommand(command, shell, data, args.launchConfig, env)
}

export async function pinAgyCommand(
  command: string,
  shell: AgentStartupShell,
  data: string,
  config?: SleepingAgentLaunchConfig,
  env?: NodeJS.ProcessEnv
) {
  const { start, end } = unwrapAgentCommandSlice(command, shell)
  const parsed = tokenizeStartupCommand(command.slice(start, end), shell)
  if (!parsed.ok) {
    return command
  }
  let head = startupProgramTokenIndex(parsed.tokens, shell)
  while (shell === 'posix' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parsed.tokens[head])) {
    head++
  }
  const span = parsed.spans[head]
  if (!span || span.divergesFromShell || !/^agy(?:\.exe)?$/i.test(parsed.tokens[head])) {
    return command
  }
  let pin = config?.agentEnv.ORCA_AGY_PIN
  if (pin === undefined) {
    const profile = await selectedAgyProfile(data)
    pin = profile ? `id:${profile.accountId}` : 'default'
  } else if (pin !== 'default') {
    if (!pin.startsWith('id:')) {
      throw new Error('Invalid saved agy account.')
    }
    await requireAntigravityProfile(data, pin.slice(3), homedir())
  }
  if (config) {
    config.agentEnv = { ...config.agentEnv, ORCA_AGY_PIN: pin }
  }
  if (env && !env.ORCA_AGY_LAUNCHER) {
    if (pin !== 'default') {
      throw new Error('Managed agy requires a native Orca launcher.')
    }
    if (shell !== 'powershell') {
      return command
    }
  }
  if (shell === 'cmd') {
    if (pin !== 'default') {
      throw new Error('Use PowerShell for managed agy launches.')
    }
    return command
  }
  const launcher = shell === 'powershell' ? '__OrcaRunAgy' : '"$ORCA_AGY_LAUNCHER" __agy-profile'
  const prefix = command.slice(0, start + (shell === 'powershell' ? 0 : span.start))
  return `${prefix}${launcher} ${pin}${command.slice(start + span.end)}`
}
