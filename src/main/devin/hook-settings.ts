import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildManagedCommandHook,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  hookEventList,
  hooksObject
} from '../agent-hooks/installation/configuration/hook-settings-shape'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { resolveXdgAppConfigDirectory } from '../../shared/agent-launch/environment/xdg-app-config-directory'

// No matchers: Devin expects regexes, so Claude's "*" is invalid.
export const DEVIN_EVENT_NAMES = [
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'PostCompaction',
  'SessionEnd',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest'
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

export function getDevinRemoteConfigPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/$/, '')}/.config/devin/config.json`
}

export function applyDevinManagedHooks(
  config: HooksConfig,
  command: string,
  scriptFileName: string
): HooksConfig {
  const nextHooks = { ...hooksObject(config.hooks) }
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)

  for (const eventName of DEVIN_EVENT_NAMES) {
    const current = hookEventList(nextHooks, eventName)
    const cleaned = removeManagedCommands(current, isManagedCommand)
    nextHooks[eventName] = [...cleaned, { hooks: [buildManagedCommandHook(command)] }]
  }

  return { ...config, hooks: nextHooks }
}

export function removeDevinManagedHooks(
  config: HooksConfig,
  scriptFileName: string
): {
  config: HooksConfig
  changed: boolean
} {
  if (!isPlainRecord(config.hooks)) {
    return { config, changed: false }
  }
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
