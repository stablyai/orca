import { homedir } from 'node:os'
import { join } from 'node:path'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsGuardedBatchHookCommand } from '../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { HOOK_PARENT_CAPTURE } from '../agent-hooks/installation/scripts/hook-process-capture'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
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
  const fallbackStdout = getAntigravityNoOpStdout(event.eventName)
  const command = wrapPosixHookCommand(
    scriptPath,
    { ORCA_ANTIGRAVITY_EVENT: event.eventName },
    {
      fallbackStdout,
      stdinMayStayOpen: true,
      captureParent: fallbackStdout === undefined
    }
  )
  // ACP hosts tokenize the command into argv; the shell must be the executable, not `if`.
  return `/bin/sh -c ${quotePosixShell(fallbackStdout === undefined ? command : `${HOOK_PARENT_CAPTURE}${command}`)}`
}

export function getAntigravityManagedCommand(scriptPath: string, event: AntigravityEvent): string {
  if (process.platform === 'win32') {
    return wrapWindowsGuardedBatchHookCommand(getAntigravityWindowsWrapperScriptPath(event), {
      fallbackStdout: getAntigravityNoOpStdout(event.eventName),
      allowJsonObjectFallback: true,
      stdinMayStayOpen: true
    })
  }
  return getAntigravityPosixManagedCommand(scriptPath, event)
}
