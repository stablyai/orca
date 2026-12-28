import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import {
  buildManagedCommandHook,
  type HookDefinition
} from '../agent-hooks/installation/configuration/hook-config-schema'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { readManagedHookEventsFromJson } from '../agent-hooks/installation/configuration/managed-hooks-json-events'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { parseMuseSettingsText } from './hook-config-json'
import { managedMuseAccountConfigHomes } from './muse-managed-account-env'
import { resolveXdgAppConfigDirectory } from '../../shared/agent-launch/environment/xdg-app-config-directory'

const MUSE_SCRIPT_BASE = 'muse-hook'

// Muse 1.3 uses Claude-shaped events; subagent events track background children, never the parent's own status.
export const MUSE_HOOK_EVENTS = [
  'SessionStart',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd',
  'Notification',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'StopFailure',
  'Interrupt'
] as const

export const MUSE_MANAGED_HOOKS_FILE_NAME = 'muse-hooks.json'

function getMuseConfigDir(home: string, configHome?: string): string {
  return resolveXdgAppConfigDirectory(
    { XDG_CONFIG_HOME: configHome?.trim() || process.env.XDG_CONFIG_HOME },
    home,
    'muse'
  )
}

export function getMuseConfigPath(configHome?: string): string {
  return join(getMuseConfigDir(homedir(), configHome), 'settings.json')
}

export function getMuseManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${MUSE_SCRIPT_BASE}.cmd` : `${MUSE_SCRIPT_BASE}.sh`
}

export function getMuseManagedScriptPath(): string {
  return getSharedManagedScriptPath(getMuseManagedScriptFileName())
}

export function getMuseManagedHooksPath(): string {
  return getSharedManagedScriptPath(MUSE_MANAGED_HOOKS_FILE_NAME)
}

export function getMuseRemoteConfigPath(remoteHome: string): string {
  // SFTP does not expose remote XDG_CONFIG_HOME; use Muse's default path.
  return `${remoteHome.replace(/\/$/, '')}/.config/muse/settings.json`
}

export function getMuseRemoteManagedHooksPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${MUSE_MANAGED_HOOKS_FILE_NAME}`
}

export function getMuseManagedCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsBatchHookCommand(scriptPath)
    : wrapPosixHookCommand(scriptPath)
}

export function getMuseRemoteManagedCommand(scriptPath: string): string {
  return wrapPosixHookCommand(scriptPath)
}

// This managed file contains no user content; unlike inline hooks, it can be replaced wholesale.
export function buildMuseManagedHooksFile(command: string): string {
  const hooks: Record<string, HookDefinition[]> = {}
  for (const event of MUSE_HOOK_EVENTS) {
    const hook = buildManagedCommandHook(command)
    // Muse refuses synchronous Interrupt hooks.
    hooks[event] = [{ hooks: [event === 'Interrupt' ? { ...hook, async: true } : hook] }]
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}

export async function refreshMuseManagedHooksFile(): Promise<void> {
  const managedHooksPath = getMuseManagedHooksPath()
  const configPaths = [
    getMuseConfigPath(),
    ...managedMuseAccountConfigHomes().map((configHome) => getMuseConfigPath(configHome))
  ]
  const [existing, ...settingsTexts] = await Promise.all([
    readFile(managedHooksPath, 'utf8').catch(() => null),
    ...configPaths.map((path) => readFile(path, 'utf8').catch(() => null))
  ])
  const anyPointsToManaged = settingsTexts.some((settings) => {
    const config = settings === null ? null : parseMuseSettingsText(settings, 'Muse settings.json')
    return config?.managed_hooks_path === managedHooksPath
  })
  if (!existing || !anyPointsToManaged) {
    return
  }
  const next = buildMuseManagedHooksFile(getMuseManagedCommand(getMuseManagedScriptPath()))
  if (existing !== next) {
    await refreshManagedScriptIfPresent(managedHooksPath, next)
  }
}

export function readManagedMuseHookEvents(
  parsed: unknown,
  isManagedCommand: (command: string | undefined) => boolean
): Set<string> {
  return readManagedHookEventsFromJson(parsed, MUSE_HOOK_EVENTS, isManagedCommand)
}

export function getMuseManagedCommandMatcher(): (command: string | undefined) => boolean {
  return createManagedCommandMatcher(getMuseManagedScriptFileName())
}
