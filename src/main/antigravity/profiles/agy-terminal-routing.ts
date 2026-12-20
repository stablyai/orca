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
import { envSelectsAgyAdcAuth, envValue } from '../antigravity-chat-credential'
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
    onRoute?: RouteListener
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
  if (shell === 'posix' && parsed.tokens[head] === 'env') {
    head++
    while (/^(?:-i|--ignore-environment|--unset=\w+|\w+=.*)$/.test(parsed.tokens[head])) {
      head++
    }
    if (parsed.tokens[head] === '--') {
      head++
    }
  }
  const span = parsed.spans[head]
  if (!span || span.divergesFromShell || !/^agy(?:\.exe)?$/i.test(parsed.tokens[head])) {
    return null
  }
  return {
    start,
    span,
    argv: parsed.tokens.slice(head + 1),
    prefix: command.slice(0, start + span.start)
  }
}

type RouteListener = (
  route: AgyTerminalRoute,
  found: NonNullable<ReturnType<typeof findAgyCommandSpan>>
) => void

function interactive(argv: string[]) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      break
    }
    if (/^--?(?:p|print|prompt|help|h|version|v|hub|input-format|output-format)(?:=|$)/.test(arg)) {
      return false
    }
    if (
      /^--?(?:i|prompt-interactive|model|agent|add-dir|effort|conversation|r|resume|project|new-project|mode|settings|log-file)$/.test(
        arg
      )
    ) {
      i++
    } else if (
      /^(?:acp|agents?|changelog|conversations|help|install|login|logout|mcp|mic-serve|models|plugins?|remote-control|server|update|usage|version)$/.test(
        arg
      )
    ) {
      return false
    }
  }
  return true
}

function defaultOverrides(prefix: string, shell: AgentStartupShell) {
  const overrides: NodeJS.ProcessEnv = {}
  const parsed = tokenizeStartupCommand(prefix, shell)
  if (!parsed.ok) {
    return null
  }
  const { tokens } = parsed
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '-i' || token === '--ignore-environment') {
      return null
    }
    const unset =
      token === '-u' || token === 'Remove-Item'
        ? tokens[++i]?.replace(/^Env:/, '')
        : token.match(/^--unset=(\w+)$/)?.[1]
    const assignment = /^(?:\$env:)?(\w+)=(.*)$/s.exec(token)
    const key = unset ?? assignment?.[1]
    if (
      !key ||
      !/^(?:AGY_.*|HOME|USERPROFILE|GEMINI_HOME|XDG_.*|DBUS_SESSION_BUS_ADDRESS)$/i.test(key)
    ) {
      continue
    }
    const value = shell === 'powershell' ? assignment?.[2].replace(/;$/, '') : assignment?.[2]
    if (value && /[$`~%!]/.test(value)) {
      return null
    }
    overrides[shell === 'posix' ? key : key.toUpperCase()] = value
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (key !== 'AGY_ADC_AUTH' && value !== envValue(process.env, key)) {
      return null
    }
  }
  return envSelectsAgyAdcAuth(overrides) ? null : overrides
}

export async function routeAgyTerminalLaunch(
  command: string | undefined,
  shell: AgentStartupShell,
  local: boolean,
  env: NodeJS.ProcessEnv,
  args: {
    launchConfig?: SleepingAgentLaunchConfig
    env?: NodeJS.ProcessEnv
  } = {},
  launchConfig: SleepingAgentLaunchConfig | undefined = args.launchConfig
) {
  let managedRoute: ManagedAgyTerminalRoute | undefined
  let interactiveRoute: AgyTerminalRoute | undefined
  let inlineEnv: NodeJS.ProcessEnv | undefined
  const routed = await routeAgyTerminal(command, shell, local, env, {
    launchConfig,
    env: args.env,
    onRoute: (route, found) => {
      managedRoute = route ?? undefined
      if (!interactive(found.argv)) {
        return
      }
      if (!route) {
        const overrides = defaultOverrides(found.prefix, shell)
        if (!overrides) {
          return
        }
        inlineEnv = overrides
      }
      interactiveRoute = route
    }
  })
  return { command: routed, managedRoute, interactiveRoute, inlineEnv }
}

export async function pinAgyCommand(
  command: string,
  shell: AgentStartupShell,
  data: string,
  config?: SleepingAgentLaunchConfig,
  env?: NodeJS.ProcessEnv,
  onRoute?: RouteListener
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
      onRoute?.(route, found)
      return command
    }
  }
  if (shell === 'cmd') {
    if (pin !== 'default') {
      throw new Error('Use PowerShell for managed agy launches.')
    }
    onRoute?.(route, found)
    return command
  }
  onRoute?.(route, found)
  const launcher = shell === 'powershell' ? '__OrcaRunAgy' : '"$ORCA_AGY_LAUNCHER" __agy-profile'
  const prefix = command.slice(0, start + (shell === 'powershell' ? 0 : span.start))
  return `${prefix}${launcher} ${pin}${command.slice(start + span.end)}`
}
