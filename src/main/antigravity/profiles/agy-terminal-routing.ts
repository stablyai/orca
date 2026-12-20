import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-command-setup-prefix'
import { stripAgyHostEnvironment } from '../../../shared/shell/launch/agents/agy-shell-function'
import { startupProgramTokenIndex } from '../../../shared/agent-launch/startup/powershell-call-operator'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { agyProfileRoutingEnabled, selectedAgyProfile } from './agy-profile-launch'

export function installAgyLauncher(
  env: NodeJS.ProcessEnv,
  data: string,
  launcher: string | null,
  wsl?: boolean
) {
  if (wsl) {
    stripAgyHostEnvironment(env)
    return
  }
  delete env.ORCA_AGY_PIN
  delete env.ORCA_AGY_LAUNCHER
  delete env.ORCA_AGY_USER_DATA
  if (agyProfileRoutingEnabled() && launcher && !/\.(cmd|bat)$/i.test(launcher)) {
    env.ORCA_AGY_LAUNCHER = launcher
    env.ORCA_AGY_USER_DATA = data
  }
}

export function routeAgyTerminal(
  command: string | undefined,
  shell: AgentStartupShell,
  local: boolean,
  env: NodeJS.ProcessEnv
) {
  if (!local) {
    stripAgyHostEnvironment(env)
    return command
  }
  if (!command || !agyProfileRoutingEnabled()) {
    return command
  }
  return pinAgyCommand(command, shell, getProfileUserDataPath())
}

export async function pinAgyCommand(command: string, shell: AgentStartupShell, data: string) {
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
  const profile = await selectedAgyProfile(data)
  if (shell === 'cmd') {
    if (profile) {
      throw new Error('Use PowerShell for managed agy launches.')
    }
    return command
  }
  const launcher = shell === 'powershell' ? '& $env:ORCA_AGY_LAUNCHER' : '"$ORCA_AGY_LAUNCHER"'
  const pin = profile ? `id:${profile.accountId}` : 'default'
  const prefix = command.slice(0, start + (shell === 'powershell' ? 0 : span.start))
  return `${prefix}${launcher} __agy-profile ${pin}${command.slice(start + span.end)}`
}
