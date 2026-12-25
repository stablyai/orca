import { buildManagedCommandHook } from '../../agent-hooks/installation/configuration/hook-config-schema'
import type { HookCommandConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  usesPosixExecHookDrain,
  wrapRuntimeHomeHookCommand
} from '../../agent-hooks/installation/commands/runtime-home-hook-command'
import {
  CLAUDE_HOOK_SETTINGS,
  getManagedLifecycleHook,
  getRemoteManagedEventCommand,
  type ManagedHookFormOptions
} from './hook-settings'
import {
  CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS,
  withWindowsPermissionAnswer
} from './claude-async-permission-request'
import { CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS } from './claude-hook-decision-script'

// Why 30 s: past the script's wait for Orca, a loaded host needs the rest to start and spool.
const CLAUDE_PRE_TOOL_USE_HOOK_TIMEOUT_SECONDS = CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 22

/** The managed entry for one Claude hook event; a waiting PermissionRequest outlasts Orca's hold. */
export function getManagedEventHook(
  eventName: string,
  scriptPath: string,
  settings = CLAUDE_HOOK_SETTINGS,
  nativeHookPath: string | null = null,
  options: ManagedHookFormOptions = {}
): HookCommandConfig {
  if (process.platform === 'win32') {
    const hook = getManagedLifecycleHook(scriptPath, settings, nativeHookPath, options)
    return eventName === 'PermissionRequest' &&
      settings.scriptBaseName === CLAUDE_HOOK_SETTINGS.scriptBaseName
      ? withWindowsPermissionAnswer(hook)
      : hook
  }
  const hook = getPosixManagedEventHook(eventName, scriptPath, options.posixOnly)
  return eventName === 'PermissionRequest'
    ? { ...hook, timeout: CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS }
    : hook
}

const previousPosixCommandByBaseName = new Map<string, string>()

function getPreviousPosixManagedCommand(scriptBaseName: string): string {
  const cached = previousPosixCommandByBaseName.get(scriptBaseName)
  if (cached !== undefined) {
    return cached
  }
  const command = wrapRuntimeHomeHookCommand(scriptBaseName, {
    neutralJsonWhenMissing: true,
    posixExecDrain: false
  })
  previousPosixCommandByBaseName.set(scriptBaseName, command)
  return command
}

/** Forms an installed entry may take: the .cmd launcher, then the exe forms Orca has written. */
export function getInstalledManagedEventHookForms(
  eventName: string,
  scriptPath: string,
  settings: typeof CLAUDE_HOOK_SETTINGS,
  exePath: string | null
): HookCommandConfig[] {
  const form = (path: string | null, options: ManagedHookFormOptions = {}): HookCommandConfig =>
    getManagedEventHook(eventName, scriptPath, settings, path, options)
  if (process.platform !== 'win32' || !settings.usesWindowsCompatLauncher) {
    const current = form(null)
    if (
      !usesPosixExecHookDrain(settings.scriptBaseName) ||
      (process.platform !== 'win32' && eventName === 'PostCompact')
    ) {
      return [current]
    }
    return [
      current,
      form(null, { posixOnly: true }),
      { ...current, command: getPreviousPosixManagedCommand(settings.scriptBaseName) }
    ]
  }
  // An installed exec form proves its CLI accepted it, whatever the probe now reports.
  return exePath
    ? [
        form(null),
        form(exePath, { execForm: true }),
        form(exePath, { execForm: true, guarded: true }),
        form(exePath)
      ]
    : [form(null)]
}

/** The POSIX managed entry, local or remote; PreToolUse outlasts the script's wait for Orca. */
export function getPosixManagedEventHook(
  eventName: string,
  scriptPath: string,
  posixOnly = false
): HookCommandConfig {
  return buildManagedCommandHook(
    getRemoteManagedEventCommand(eventName, scriptPath, posixOnly),
    eventName === 'PreToolUse' ? CLAUDE_PRE_TOOL_USE_HOOK_TIMEOUT_SECONDS : undefined
  )
}
