import { homedir } from 'node:os'
import { join } from 'node:path'
import { unwrapAgentCommandSlice } from '#shared/agent-launch/startup/agent-command-setup-prefix'
import { tokenizeStartupCommand } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  polytokenHostProfile,
  resolvePolytokenHookDirectory
} from '../agent-hooks/installation/agent-home-login-shell'

type HookSettings = AgentLaunchProfileSettings & Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>

// The guest only needs these paths, never the command or the rest of the launch environment.
export function polytokenLaunchRoots(settings?: HookSettings | null) {
  const { POLYTOKEN_CONFIG_PATH, XDG_CONFIG_HOME } = resolveTuiAgentLaunchEnv(
    'polytoken',
    settings,
    'linux'
  )
  const roots = { POLYTOKEN_CONFIG_PATH, XDG_CONFIG_HOME }
  const command = settings?.agentCmdOverrides?.polytoken?.trim()
  if (!command) {
    return roots
  }
  const parsed = tokenizeStartupCommand(command, 'posix')
  if (!parsed.ok) {
    return null
  }
  const { start } = unwrapAgentCommandSlice(command, 'posix')
  // Assignments before a setup command belong to that command, not to the agent.
  const boundary = parsed.tokens.findLastIndex(
    (token, i) => token === '&&' && parsed.spans[i].start < start
  )
  for (let i = boundary + 1; i < parsed.tokens.length; i++) {
    const token = parsed.tokens[i]
    const span = parsed.spans[i]
    if (span.start >= start) {
      // An unconsumed setup prefix is not a reliable executable boundary.
      if (token === 'cd' || token === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
        return null
      }
      break
    }
    if (token === 'env') {
      while (parsed.tokens[i + 1] === '-u') {
        const name = parsed.tokens[i + 2]
        if (name === 'POLYTOKEN_CONFIG_PATH' || name === 'XDG_CONFIG_HOME') {
          roots[name] = ''
        }
        i += 2
      }
      continue
    }
    const key = token.slice(0, token.indexOf('='))
    if (key !== 'POLYTOKEN_CONFIG_PATH' && key !== 'XDG_CONFIG_HOME') {
      continue
    }
    if (
      span.shellExpands ||
      span.divergesFromShell ||
      span.unquotedShellSyntax ||
      !command.startsWith(`${key}=`, span.start)
    ) {
      return null
    }
    roots[key] = token.slice(key.length + 1)
  }
  return roots
}

export function localPolytokenHookPath(settings?: HookSettings): string | null {
  const root = resolvePolytokenHookDirectory(
    polytokenHostProfile(),
    polytokenLaunchRoots(settings),
    homedir()
  )
  return root ? join(root, 'hooks.json') : null
}
