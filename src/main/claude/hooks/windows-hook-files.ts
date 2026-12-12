import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import { getLockedExecutableAsidePath } from '../../agent-hooks/installation/scripts/locked-executable-rename'
import {
  restoreManagedScript,
  scriptStillExists
} from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  buildWindowsHookEnvironmentGuardLines,
  WINDOWS_HOOK_STDIN_DRAIN_COMMAND
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  resolveBundledWindowsNativeHookExecutable,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
} from '../../agent-hooks/installation/commands/windows-native-hook-executable'
import { publishBundledWindowsNativeHookExecutable } from '../../agent-hooks/installation/scripts/windows-native-hook-publish'
import { WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD } from '../../agent-hooks/installation/scripts/claude-background-job-guard'
import { PROFILE_AT_DEFAULT_HOME_DETAIL } from './claude-profile-hook-target'

const PAYLOAD_FILE_NAME = 'claude-hook-impl.cmd'

export function getWindowsClaudeHookPayloadPath(entryPath: string): string {
  return join(dirname(entryPath), PAYLOAD_FILE_NAME)
}

export function getWindowsClaudeHookExecutablePath(entryPath: string): string {
  return join(dirname(entryPath), WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
}

/** Copy bytes unchanged to preserve Authenticode; return null to register the .cmd fallback. */
export function installWindowsClaudeHookExecutable(entryPath: string): string | null {
  const destination = getWindowsClaudeHookExecutablePath(entryPath)
  try {
    rmSync(getLockedExecutableAsidePath(destination), { force: true })
  } catch {
    // Leave a locked aside for a later install.
  }
  const source = resolveBundledWindowsNativeHookExecutable()
  try {
    if (source) {
      writeManagedScript(destination, readFileSync(source), { moveLockedTargetAside: true })
      return destination
    }
  } catch {
    // Locked executable and aside files can block replacement.
  }
  // Existing executable builds all support the claude command.
  return existsSync(destination) ? destination : null
}

export function getWindowsClaudeHookFileStatus(
  status: AgentHookInstallStatus,
  entryPath: string,
  exeRegistered: boolean
): AgentHookInstallStatus {
  if (status.state !== 'installed') {
    return status
  }
  if (!existsSync(entryPath) || !existsSync(getWindowsClaudeHookPayloadPath(entryPath))) {
    return { ...status, state: 'partial', detail: 'Managed Claude hook script is missing' }
  }
  if (exeRegistered && !existsSync(getWindowsClaudeHookExecutablePath(entryPath))) {
    return { ...status, state: 'partial', detail: 'Managed Claude hook executable is missing' }
  }
  return status
}

export function installWindowsClaudeHookFiles(entryPath: string, payload: string): void {
  writeManagedScript(getWindowsClaudeHookPayloadPath(entryPath), payload)
  writeManagedScript(entryPath, getWindowsClaudeHookEntry())
}

export function getWindowsClaudeHookEntry(): string {
  return [
    '@echo off',
    // Inherited delayed expansion would eat exclamation marks in the profile path.
    'setlocal DisableDelayedExpansion',
    `set "ORCA_CLAUDE_HOOK_IMPL=%~dp0${PAYLOAD_FILE_NAME}"`,
    'if not exist "%ORCA_CLAUDE_HOOK_IMPL%" goto :missing_impl',
    // Transfer control without CALL's second expansion of percent signs in the path.
    // A payload that exists but cannot start (locked, quarantined) falls through to the neutral reply.
    '"%ORCA_CLAUDE_HOOK_IMPL%"',
    ':missing_impl',
    'echo {}',
    ...buildWindowsHookEnvironmentGuardLines(),
    WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
    WINDOWS_HOOK_STDIN_DRAIN_COMMAND,
    'exit /b 0',
    ''
  ].join('\r\n')
}

/** `null`: no settings file registers the hook, but one could not be read to confirm it. */
export type ClaudeHooksRegistered = () => boolean | null

/** Whether any settings file's status registers the hook; `null` when an unreadable one might. */
export function hooksRegisteredIn(statuses: AgentHookInstallStatus[]): boolean | null {
  if (statuses.some((status) => status.managedHooksPresent)) {
    return true
  }
  const unreadable = (status: AgentHookInstallStatus): boolean =>
    status.state === 'error' && status.detail !== PROFILE_AT_DEFAULT_HOME_DETAIL
  return statuses.some(unreadable) ? null : false
}

let warnedUnconfirmedRegistration = false

async function exeIsMissing(exePath: string): Promise<boolean> {
  try {
    return !(await scriptStillExists(exePath))
  } catch {
    // An unreadable exe is not proven missing; leave it to the refresh.
    return false
  }
}

function confirmHooksRegistered(hooksRegistered: ClaudeHooksRegistered): boolean {
  let registered: boolean | null
  try {
    registered = hooksRegistered()
  } catch {
    registered = null
  }
  if (registered === null && !warnedUnconfirmedRegistration) {
    warnedUnconfirmedRegistration = true
    console.warn(
      '[agent-hooks] Claude hook exe is missing, but Claude settings could not be read to confirm the hook is registered; not restoring it'
    )
  }
  return registered === true
}

export async function refreshWindowsClaudeHookFiles(
  entryPath: string,
  payload: string,
  hooksRegistered: ClaudeHooksRegistered
): Promise<void> {
  const installed = await scriptStillExists(entryPath)
  const exePath = getWindowsClaudeHookExecutablePath(entryPath)
  // While Claude's settings still register the hook, a deleted or quarantined exe is restored:
  // entries that launch it directly would otherwise fail on every hook event. Uninstall keeps
  // the entry script, so its presence alone does not prove the hook is registered. Settings
  // are read only when the exe is actually missing, which keeps startup cheap.
  const restoreExe =
    installed && (await exeIsMissing(exePath)) && confirmHooksRegistered(hooksRegistered)
  await publishBundledWindowsNativeHookExecutable(exePath, { createMissing: restoreExe })
  // Refresh only surviving entries; creating a missing entry requires installation.
  if (!installed) {
    return
  }
  // Publish payload first so a failed migration preserves the old single-file hook.
  await restoreManagedScript(getWindowsClaudeHookPayloadPath(entryPath), payload)
  await restoreManagedScript(entryPath, getWindowsClaudeHookEntry())
}
