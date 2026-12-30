import {
  hookEventList,
  HookSettingsShapeError,
  isEmptyValue
} from '../agent-hooks/installation/configuration/hook-settings-shape'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import {
  buildManagedCommandHook,
  type HookDefinition
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { isPlainRecord } from '#shared/validation/plain-record'

const ZCODE_SCRIPT_BASE = 'zcode-hook'

/** Match ZCode lifecycle events. Omitted matchers mean all tools; Claude-style * is not valid ZCode syntax. */
export const ZCODE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop'
] as const

/** User-edited hooks.events values stay unknown until narrowed at use, never assumed well-formed. */
export type ZCodeHooksRuntimeConfig = {
  enabled?: boolean
  events?: Record<string, unknown>
  [key: string]: unknown
}

export type ZCodeConfig = {
  hooks?: ZCodeHooksRuntimeConfig
  [key: string]: unknown
}

export function getZCodeConfigPath(): string {
  // ZCode resolves ~/.zcode/cli from homedir on every platform, without APPDATA/XDG branching.
  return join(homedir(), '.zcode', 'cli', 'config.json')
}

function getZCodeRemoteCliDir(remoteHome: string): string {
  return `${remoteHome.replace(/\/$/, '')}/.zcode/cli`
}

export function getZCodeRemoteConfigPath(remoteHome: string): string {
  return `${getZCodeRemoteCliDir(remoteHome)}/config.json`
}

/** npm zcode-app-cli reads this file instead of config.json. */
export function getZCodeAppCliSettingsPath(): string {
  // Relative overrides resolve against the zcode process cwd, which Orca cannot know.
  const override = process.env.ZCODE_CLI_SETTINGS_FILE?.trim()
  return override && isAbsolute(override)
    ? override
    : join(homedir(), '.zcode', 'cli', 'setting.json')
}

export function getZCodeRemoteAppCliSettingsPath(remoteHome: string): string {
  return `${getZCodeRemoteCliDir(remoteHome)}/setting.json`
}

export function getZCodeManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${ZCODE_SCRIPT_BASE}.cmd` : `${ZCODE_SCRIPT_BASE}.sh`
}

export function getZCodePosixManagedScriptFileName(): string {
  return `${ZCODE_SCRIPT_BASE}.sh`
}

export function getZCodeManagedScriptPath(): string {
  return getSharedManagedScriptPath(getZCodeManagedScriptFileName())
}

export function getZCodeManagedCommand(scriptPath: string): string {
  if (process.platform === 'win32') {
    return wrapWindowsBatchHookCommand(scriptPath)
  }
  return wrapPosixHookCommand(scriptPath)
}

export function getZCodeRemoteManagedCommand(scriptPath: string): string {
  return wrapPosixHookCommand(scriptPath)
}

function getZCodeManagedCommandMatcher(
  scriptFileName = getZCodeManagedScriptFileName()
): (command: string | undefined) => boolean {
  return createManagedCommandMatcher(scriptFileName)
}

export function readZCodeEventMap(config: ZCodeConfig): Record<string, unknown> {
  const events = config.hooks?.events
  return isPlainRecord(events) ? events : {}
}

function readEventDefinitions(
  events: Record<string, unknown>,
  eventName: string
): HookDefinition[] {
  const definitions = events[eventName]
  if (!Array.isArray(definitions)) {
    return []
  }
  // Filter malformed user scalars/nulls once so hook consumers cannot throw.
  return definitions.filter((definition): definition is HookDefinition => isPlainRecord(definition))
}

export function applyZCodeManagedHooks(
  config: ZCodeConfig,
  command: string,
  scriptFileName = getZCodeManagedScriptFileName()
): ZCodeConfig {
  const enabled: unknown = config.hooks?.enabled
  if (!isEmptyValue(enabled) && typeof enabled !== 'boolean') {
    throw new HookSettingsShapeError('hooks.enabled', 'true or false')
  }
  const nextEvents = { ...readZCodeEventMap(config) }
  const isManagedCommand = getZCodeManagedCommandMatcher(scriptFileName)

  for (const eventName of ZCODE_HOOK_EVENTS) {
    const current = hookEventList(nextEvents, eventName, 'hooks.events')
    const cleaned = removeManagedCommands(current, isManagedCommand)
    nextEvents[eventName] = [...cleaned, { hooks: [buildManagedCommandHook(command)] }]
  }

  return {
    ...config,
    hooks: {
      ...config.hooks,
      // Events do not run under ZCode's default disabled flag; installation must enable hooks.
      enabled: true,
      events: nextEvents
    }
  }
}

export function removeZCodeManagedHooks(
  config: ZCodeConfig,
  scriptFileName = getZCodeManagedScriptFileName()
): { config: ZCodeConfig; changed: boolean } {
  const events = readZCodeEventMap(config)
  const nextEvents = { ...events }
  const isManagedCommand = getZCodeManagedCommandMatcher(scriptFileName)
  let changed = false

  for (const [eventName, value] of Object.entries(nextEvents)) {
    // Preserve malformed/non-array values Orca never owned.
    if (!Array.isArray(value)) {
      continue
    }
    const cleaned = removeManagedCommands(value, isManagedCommand)
    // Only change owned events; otherwise removing managed hooks also deletes unrelated user-empty entries.
    if (JSON.stringify(cleaned) === JSON.stringify(value)) {
      continue
    }
    changed = true
    if (cleaned.length === 0) {
      delete nextEvents[eventName]
    } else {
      nextEvents[eventName] = cleaned
    }
  }

  if (!changed) {
    return { config, changed: false }
  }
  // Do not disable hook runtime on removal; user hooks still need it.
  return { config: { ...config, hooks: { ...config.hooks, events: nextEvents } }, changed: true }
}

export function readManagedZCodeHookEvents(
  config: ZCodeConfig,
  scriptFileName = getZCodeManagedScriptFileName()
): Set<string> {
  const isManagedCommand = getZCodeManagedCommandMatcher(scriptFileName)
  const events = readZCodeEventMap(config)
  return new Set(
    ZCODE_HOOK_EVENTS.filter((eventName) =>
      readEventDefinitions(events, eventName).some((definition) =>
        hookDefinitionHasManagedCommand(definition, isManagedCommand)
      )
    )
  )
}

export function isZCodeHooksEnabled(config: ZCodeConfig): boolean {
  return config.hooks?.enabled === true
}
