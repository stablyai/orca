import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { wrapWindowsDirectCmdHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { getWindowsSystem32Path } from '../agent-hooks/installation/commands/windows-powershell-hook-launcher'
import { getSystem32ExePath } from '../windows/windows-command-paths'
import { isPlainRecord } from '../../shared/validation/plain-record'

/** Copilot's native config keys: VS Code flags PascalCase keys as its deprecated Local hook format. */
const COPILOT_EVENT_BY_CONFIG_KEY = {
  sessionStart: 'SessionStart',
  sessionEnd: 'SessionEnd',
  userPromptSubmitted: 'UserPromptSubmit',
  preToolUse: 'PreToolUse',
  postToolUse: 'PostToolUse',
  postToolUseFailure: 'PostToolUseFailure',
  subagentStart: 'subagentStart',
  subagentStop: 'SubagentStop',
  preCompact: 'PreCompact',
  agentStop: 'Stop',
  errorOccurred: 'ErrorOccurred',
  permissionRequest: 'PermissionRequest',
  notification: 'Notification'
} as const

export const COPILOT_HOOKS = Object.entries(COPILOT_EVENT_BY_CONFIG_KEY).map(
  ([configKey, eventName]) => ({ configKey, eventName })
)

export const COPILOT_CONFIG_KEYS: ReadonlySet<string> = new Set(
  Object.keys(COPILOT_EVENT_BY_CONFIG_KEY)
)

/** Names managed commands carry; renaming one orphans installed Windows hooks, whose ownership check lists them. */
export const COPILOT_EVENTS = Object.values(COPILOT_EVENT_BY_CONFIG_KEY)

// The script answers {} before any guard, so the skipped-script path answers the same.
export function getPosixManagedCommand(scriptPath: string, eventName: string): string {
  return wrapPosixHookCommand(
    scriptPath,
    { ORCA_COPILOT_HOOK_EVENT: eventName },
    { fallbackStdout: '{}' }
  )
}

const WINDOWS_POWERSHELL_SYSTEM32_PATH = 'WindowsPowerShell\\v1.0\\powershell.exe'

function getLegacyWindowsManagedCommand(scriptPath: string, eventName: string): string {
  const direct = wrapWindowsDirectCmdHookCommand(scriptPath)
  // /d suppresses cmd AutoRun output that would corrupt the {} response Copilot parses.
  return direct
    ? `${getWindowsSystem32Path('cmd.exe')} /d /c ${direct} ${eventName}`
    : wrapWindowsHookCommand(scriptPath, { ORCA_COPILOT_HOOK_EVENT: eventName })
}

export function getPreviousWindowsManagedCommand(
  scriptPath: string,
  eventName: string
): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  const cmdExe = getSystem32ExePath('cmd.exe')
  return wrapWindowsDirectCmdHookCommand(cmdExe) === null
    ? null
    : getLegacyWindowsManagedCommand(scriptPath, eventName)
}

export function getManagedCommand(scriptPath: string, eventName: string): string {
  if (process.platform !== 'win32') {
    return getPosixManagedCommand(scriptPath, eventName)
  }
  const cmdExe = getSystem32ExePath('cmd.exe')
  if (wrapWindowsDirectCmdHookCommand(cmdExe) === null) {
    return getLegacyWindowsManagedCommand(scriptPath, eventName)
  }
  // Arguments survive runners that ignore hook env maps and keep managed commands distinct per event.
  // Keep native backslash paths so both PowerShell and cmd.exe readers can run the hook.
  if (wrapWindowsDirectCmdHookCommand(scriptPath) !== null) {
    // /d suppresses cmd AutoRun output that would corrupt the {} response Copilot parses.
    return `${cmdExe} /d /c ${scriptPath} ${eventName}`
  }
  return wrapWindowsHookCommand(
    scriptPath,
    { ORCA_COPILOT_HOOK_EVENT: eventName },
    { executablePath: getSystem32ExePath(WINDOWS_POWERSHELL_SYSTEM32_PATH) }
  )
}

export function getManagedHookDefinition(command: string): HookDefinition {
  return process.platform === 'win32'
    ? { type: 'command', powershell: command, timeoutSec: 5 }
    : { type: 'command', bash: command, timeoutSec: 5 }
}

function hasNonEmptySiblingArgs(record: Record<string, unknown>): boolean {
  return record.args !== undefined && !(Array.isArray(record.args) && record.args.length === 0)
}

export function definitionHasCurrentCommand(definition: HookDefinition, command: string): boolean {
  if (!isPlainRecord(definition)) {
    return false
  }
  const matchesDirect =
    !hasNonEmptySiblingArgs(definition) &&
    (definition.command === command ||
      definition.bash === command ||
      definition.powershell === command)
  return (
    matchesDirect ||
    (Array.isArray(definition.hooks) &&
      definition.hooks.some(
        (hook) => isPlainRecord(hook) && !hasNonEmptySiblingArgs(hook) && hook.command === command
      ))
  )
}

export function definitionHasStaleManagedCommand(
  definition: HookDefinition,
  currentCommand: string | null,
  isManagedCommand: (command: string | undefined) => boolean
): boolean {
  if (!isPlainRecord(definition)) {
    return false
  }
  const commands = hasNonEmptySiblingArgs(definition)
    ? []
    : [definition.command, definition.bash, definition.powershell]
  if (commands.some((command) => isManagedCommand(command) && command !== currentCommand)) {
    return true
  }
  return (
    Array.isArray(definition.hooks) &&
    definition.hooks.some(
      (hook) =>
        isPlainRecord(hook) &&
        !hasNonEmptySiblingArgs(hook) &&
        isManagedCommand(hook.command) &&
        hook.command !== currentCommand
    )
  )
}

export function definitionsChanged(before: HookDefinition[], after: HookDefinition[]): boolean {
  return (
    before.length !== after.length ||
    after.some((definition, index) => definition !== before[index])
  )
}
