import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { homedir } from 'node:os'
import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-command-setup-prefix'
import {
  agyProfileRoutingEnabled,
  stripAgyHostEnvironment
} from '../../../shared/shell/launch/agents/agy-shell-function'
import { startupProgramTokenIndex } from '../../../shared/agent-launch/startup/powershell-call-operator'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { resolveLaunchedAgent } from '../../runtime/terminal/launch/runtime-agent-launch-resolution'
import { pinnedProfile, selectedAgyProfile } from './agy-profile-launch'
import { appAgyLauncher } from './agy-headless-launch'
import { usableAgyLauncher } from './agy-worker-path'

export type ManagedAgyTerminalRoute = { accountId: string; profileDir: string }
export type AgyTerminalRoute = ManagedAgyTerminalRoute | null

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
  args: {
    launchConfig?: SleepingAgentLaunchConfig
    env?: NodeJS.ProcessEnv
    onRoute?: (route: AgyTerminalRoute) => void
  } = {}
) {
  if (!local) {
    stripAgyHostEnvironment(env, { ...args.launchConfig?.agentEnv, ...args.env })
    return command
  }
  const data = await installAgyLauncher(env)
  if (!data) {
    return command
  }
  return command && pinAgyCommand(command, shell, data, args.launchConfig, env, args.onRoute)
}

function findAgyCommandSpan(command: string, shell: AgentStartupShell) {
  const { start, end } = unwrapAgentCommandSlice(command, shell)
  const parsed = tokenizeStartupCommand(command.slice(start, end), shell)
  if (!parsed.ok) {
    return null
  }
  let head = startupProgramTokenIndex(parsed.tokens, shell)
  while (shell === 'posix' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parsed.tokens[head])) {
    head++
  }
  const span = parsed.spans[head]
  if (!span || span.divergesFromShell || !/^agy(?:\.exe)?$/i.test(parsed.tokens[head])) {
    return null
  }
  return { start, end, span }
}

export async function routeAgyTerminalLaunch(
  command: string | undefined,
  shell: AgentStartupShell,
  local: boolean,
  env: NodeJS.ProcessEnv,
  args: {
    launchAgent?: unknown
    launchConfig?: SleepingAgentLaunchConfig
    env?: NodeJS.ProcessEnv
  } = {},
  launchConfig: SleepingAgentLaunchConfig | undefined = args.launchConfig
): Promise<{
  command: string | undefined
  managedRoute?: ManagedAgyTerminalRoute
  interactiveRoute?: AgyTerminalRoute
}> {
  let route: AgyTerminalRoute | undefined
  const routed = await routeAgyTerminal(command, shell, local, env, {
    launchConfig,
    env: args.env,
    onRoute: (resolved) => {
      route = resolved
    }
  })
  const found = route !== undefined && command ? findAgyCommandSpan(command, shell) : null
  const invocation =
    found && command ? command.slice(found.start + found.span.start, found.end) : command
  const interactive =
    route !== undefined && resolveLaunchedAgent(invocation, args.launchAgent) === 'antigravity'
  return {
    command: routed,
    managedRoute: route ?? undefined,
    interactiveRoute: interactive ? route : undefined
  }
}

export async function pinAgyCommand(
  command: string,
  shell: AgentStartupShell,
  data: string,
  config?: SleepingAgentLaunchConfig,
  env?: NodeJS.ProcessEnv,
  onRoute?: (route: AgyTerminalRoute) => void
) {
  const found = findAgyCommandSpan(command, shell)
  if (!found) {
    return command
  }
  const { start, span } = found
  let pin = config?.agentEnv.ORCA_AGY_PIN
  let route: AgyTerminalRoute = null
  if (pin === undefined) {
    const profile = await selectedAgyProfile(data)
    if (profile) {
      pin = `id:${profile.accountId}`
      route = { accountId: profile.accountId, profileDir: profile.profileDir }
    } else {
      pin = 'default'
    }
  } else if (pin !== 'default') {
    if (!pin.startsWith('id:')) {
      throw new Error('Invalid saved agy account.')
    }
    const accountId = pin.slice(3)
    const profileDir = await pinnedProfile(data, accountId, homedir())
    route = { accountId, profileDir }
  }
  if (config) {
    config.agentEnv = { ...config.agentEnv, ORCA_AGY_PIN: pin }
  }
  if (env && !env.ORCA_AGY_LAUNCHER) {
    if (pin !== 'default') {
      throw new Error('Managed agy requires a native Orca launcher.')
    }
    if (shell !== 'powershell') {
      onRoute?.(route)
      return command
    }
  }
  if (shell === 'cmd') {
    if (pin !== 'default') {
      throw new Error('Use PowerShell for managed agy launches.')
    }
    onRoute?.(route)
    return command
  }
  onRoute?.(route)
  const launcher = shell === 'powershell' ? '__OrcaRunAgy' : '"$ORCA_AGY_LAUNCHER" __agy-profile'
  const prefix = command.slice(0, start + (shell === 'powershell' ? 0 : span.start))
  return `${prefix}${launcher} ${pin}${command.slice(start + span.end)}`
}
