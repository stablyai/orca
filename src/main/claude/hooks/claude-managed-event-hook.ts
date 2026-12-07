import { buildManagedCommandHook } from '../../agent-hooks/installation/configuration/hook-config-schema'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  usesPosixExecHookDrain,
  wrapRuntimeHomeHookCommand
} from '../../agent-hooks/installation/commands/runtime-home-hook-command'
import {
  CLAUDE_HOOK_SETTINGS,
  findManagedEventHookForms,
  getManagedLifecycleHook,
  getManagedScriptPath,
  getRemoteManagedEventCommand,
  type NativeHookFormOptions
} from './hook-settings'
import { CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS } from './claude-hook-decision-script'
import {
  claudeAcceptsExecFormHooks,
  parseClaudeCliVersion
} from '../cli-capabilities/claude-hook-event-versions'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'

// Why 130 s: a worker's request waits up to Orca's 122 s hold, past Claude's own 2:00 auto-block.
const CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS = 130
// Why 30 s: past the script's wait for Orca, a loaded host needs the rest to start and spool.
const CLAUDE_PRE_TOOL_USE_HOOK_TIMEOUT_SECONDS = CLAUDE_PRE_TOOL_USE_ANSWER_WAIT_SECONDS + 22

/** The managed entry for one Claude hook event; local POSIX PermissionRequest outlasts Orca's hold. */
export function getManagedEventHook(
  eventName: string,
  scriptPath: string,
  settings = CLAUDE_HOOK_SETTINGS,
  nativeHookPath: string | null = null,
  options: NativeHookFormOptions = {}
): HookCommandConfig {
  if (process.platform === 'win32') {
    return getManagedLifecycleHook(scriptPath, settings, nativeHookPath, options)
  }
  const hook = getPosixManagedEventHook(eventName, scriptPath)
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
  const form = (path: string | null, options: NativeHookFormOptions = {}): HookCommandConfig =>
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
      { ...current, command: getPreviousPosixManagedCommand(settings.scriptBaseName) }
    ]
  }
  // An installed exec form proves its CLI accepted it, whatever the probe now reports.
  return exePath
    ? [
        form(null),
        form(exePath, { execForm: true }),
        form(exePath, { execForm: true, cmdGuard: true }),
        form(exePath)
      ]
    : [form(null)]
}

/**
 * Whether any event already holds an exec-form entry (direct or cmd.exe-wrapped). When the version
 * probe fails, this keeps working exec-form entries instead of flipping them to the shell form.
 */
export function hasInstalledExecFormHooks(
  config: HooksConfig,
  eventNames: string[],
  scriptPath: string,
  settings: typeof CLAUDE_HOOK_SETTINGS,
  exePath: string | null
): boolean {
  if (!exePath || process.platform !== 'win32' || !settings.usesWindowsCompatLauncher) {
    return false
  }
  // Matches the current exe path only; an entry for a moved profile is rewritten like any stale one.
  const execForms = (eventName: string): HookCommandConfig[] => [
    getManagedEventHook(eventName, scriptPath, settings, exePath, { execForm: true }),
    getManagedEventHook(eventName, scriptPath, settings, exePath, {
      execForm: true,
      cmdGuard: true
    })
  ]
  return findManagedEventHookForms(config, eventNames, execForms).matchedForms.length > 0
}

/** The entry an install writes per event; an unknown version keeps exec form only where installed. */
export function eventHookFor(
  config: HooksConfig,
  plan: ClaudeManagedHookPlan,
  exePath: string | null,
  settings: typeof CLAUDE_HOOK_SETTINGS,
  options: { claudeVersion?: string }
): (eventName: string) => HookCommandConfig {
  const scriptPath = getManagedScriptPath(settings)
  // An unparseable version (stray shim or WSL output) is as unknown as a missing one.
  const execForm =
    parseClaudeCliVersion(options.claudeVersion) !== null
      ? claudeAcceptsExecFormHooks(options.claudeVersion)
      : hasInstalledExecFormHooks(
          config,
          plan.install.map((event) => event.eventName),
          scriptPath,
          settings,
          exePath
        )
  return (eventName) => getManagedEventHook(eventName, scriptPath, settings, exePath, { execForm })
}

/** The POSIX managed entry, local or remote; PreToolUse outlasts the script's wait for Orca. */
export function getPosixManagedEventHook(eventName: string, scriptPath: string): HookCommandConfig {
  return buildManagedCommandHook(
    getRemoteManagedEventCommand(eventName, scriptPath),
    eventName === 'PreToolUse' ? CLAUDE_PRE_TOOL_USE_HOOK_TIMEOUT_SECONDS : undefined
  )
}
