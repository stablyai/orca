import { homedir } from 'node:os'
import { join } from 'node:path'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { wrapPosixHookCommand } from '../../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsDirectCmdHookCommand } from '../../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import {
  shouldRepairOrphanedWindowsHookCommand,
  wrapWindowsGuardedBatchHookCommand
} from '../../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import {
  isSafeUnicodeWindowsBatchHookPath,
  wrapWindowsHookCommand
} from '../../agent-hooks/installation/commands/windows-hook-command'
import { HOOK_PARENT_CAPTURE } from '../../agent-hooks/installation/scripts/hook-process-capture'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import { getAntigravityNoOpStdout, type AntigravityEvent } from './hook-events'

export function getAntigravityHookConfigPath(): string {
  return join(homedir(), '.gemini', 'config', 'hooks.json')
}

export function getAntigravityManagedScriptPath(): string {
  const fileName = process.platform === 'win32' ? 'antigravity-hook.cmd' : 'antigravity-hook.sh'
  return getSharedManagedScriptPath(fileName)
}

export function getAntigravityWindowsWrapperScriptPath(event: AntigravityEvent): string {
  return getSharedManagedScriptPath(event.windowsWrapperFileName)
}

export function getAntigravityPosixManagedCommand(
  scriptPath: string,
  event: AntigravityEvent
): string {
  const command = wrapPosixHookCommand(
    scriptPath,
    { ORCA_ANTIGRAVITY_EVENT: event.eventName },
    { fallbackStdout: getAntigravityNoOpStdout(event.eventName), stdinMayStayOpen: true }
  )
  // ACP hosts tokenize the command into argv; the shell must be the executable, not `if`.
  return `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${command}`)}`
}

export function getAntigravityManagedCommand(scriptPath: string, event: AntigravityEvent): string {
  if (process.platform === 'win32') {
    const wrapperPath = getAntigravityWindowsWrapperScriptPath(event)
    // Direct-exec hosts like Android Studio's antigravity-acp pass `command` straight to
    // subprocess exec with no shell or argument splitting, so cmd-safe paths must stay bare (#73791).
    return (
      wrapWindowsDirectCmdHookCommand(wrapperPath) ??
      wrapWindowsHookCommand(
        wrapperPath,
        {},
        {
          useProcessPolicyEnvironment: isSafeUnicodeWindowsBatchHookPath(wrapperPath),
          fallbackStdout: getAntigravityNoOpStdout(event.eventName),
          stdinMayStayOpen: true
        }
      )
    )
  }
  return getAntigravityPosixManagedCommand(scriptPath, event)
}

export function getAntigravityOrphanRepairCommand(
  event: AntigravityEvent,
  existingCommand: string,
  wrapperExists: boolean
): string | undefined {
  if (process.platform !== 'win32' || !shouldRepairOrphanedWindowsHookCommand(existingCommand)) {
    return undefined
  }
  const wrapperPath = getAntigravityWindowsWrapperScriptPath(event)
  // Keep a surviving bare wrapper registration intact so refresh does not
  // regress direct-exec hosts like antigravity-acp when only core scripts are gone.
  if (wrapperExists && existingCommand === wrapWindowsDirectCmdHookCommand(wrapperPath)) {
    return undefined
  }
  return wrapWindowsGuardedBatchHookCommand(wrapperPath, {
    fallbackStdout: getAntigravityNoOpStdout(event.eventName),
    stdinMayStayOpen: true
  })
}
