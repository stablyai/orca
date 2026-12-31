import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildManagedCommandHook,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { resolveXdgAppConfigDirectory } from '../../shared/agent-launch/environment/xdg-app-config-directory'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'

const DEVIN_SCRIPT_BASE = 'devin-hook'

export const DEVIN_EVENTS = [
  { eventName: 'SessionStart', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'UserPromptSubmit', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'Stop', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'PostCompaction', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'SessionEnd', definition: { hooks: [{ type: 'command', command: '' }] } },
  // Omit matchers: Devin expects regexes, so Claude's "*" is invalid.
  { eventName: 'PreToolUse', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'PostToolUse', definition: { hooks: [{ type: 'command', command: '' }] } },
  { eventName: 'PermissionRequest', definition: { hooks: [{ type: 'command', command: '' }] } }
] as const

export function getDevinConfigPath(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
    return join(appData, 'devin', 'config.json')
  }
  return join(
    resolveXdgAppConfigDirectory(
      { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
      homedir(),
      'devin'
    ),
    'config.json'
  )
}

export function getDevinManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${DEVIN_SCRIPT_BASE}.cmd` : `${DEVIN_SCRIPT_BASE}.sh`
}

export function getDevinPosixManagedScriptFileName(): string {
  return `${DEVIN_SCRIPT_BASE}.sh`
}

export function getDevinManagedScriptPath(): string {
  return getSharedManagedScriptPath(getDevinManagedScriptFileName())
}

export function getDevinRemoteConfigPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/$/, '')}/.config/devin/config.json`
}

export function getDevinManagedCommand(scriptPath: string): string {
  if (process.platform === 'win32') {
    return wrapWindowsBatchHookCommand(scriptPath)
  }
  return wrapPosixHookCommand(scriptPath)
}

// Devin's POSIX-shell Windows host cannot exec bare .cmd paths; the native powershell field skips the shell (#48483).
export function getDevinWindowsPowerShellCommand(scriptPath: string): string {
  return `& ${quotePowerShellLiteral(scriptPath)}`
}

export function getDevinRemoteManagedCommand(scriptPath: string): string {
  return wrapPosixHookCommand(scriptPath)
}

export function applyDevinManagedHooks(
  config: HooksConfig,
  command: string,
  scriptFileName = getDevinManagedScriptFileName(),
  windowsPowerShellCommand?: string
): HooksConfig {
  const nextHooks = { ...config.hooks }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)

  for (const event of DEVIN_EVENTS) {
    const current = Array.isArray(nextHooks[event.eventName]) ? nextHooks[event.eventName] : []
    const cleaned = removeManagedCommands(current, isManagedCommand)
    const hook = buildManagedCommandHook(command)
    if (windowsPowerShellCommand !== undefined) {
      hook.powershell = windowsPowerShellCommand
    }
    const definition: HookDefinition = {
      ...event.definition,
      hooks: [hook]
    }
    nextHooks[event.eventName] = [...cleaned, definition]
  }

  return { ...config, hooks: nextHooks }
}

export function removeDevinManagedHooks(
  config: HooksConfig,
  scriptFileName = getDevinManagedScriptFileName()
): {
  config: HooksConfig
  changed: boolean
} {
  const nextHooks = { ...config.hooks }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  let changed = false

  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (JSON.stringify(cleaned) !== JSON.stringify(definitions)) {
      changed = true
    }
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  return {
    config: { ...config, hooks: nextHooks },
    changed
  }
}
