import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import { getLockedExecutableAsidePath } from '../../agent-hooks/installation/scripts/locked-executable-rename'
import {
  refreshManagedScriptIfPresent,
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
import {
  WINDOWS_CODEBUDDY_JSON_POST_SCRIPT,
  WINDOWS_CODEBUDDY_POST_FILE
} from '../../agent-hooks/installation/scripts/windows-hook-json-post'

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
  const codebuddy = status.agent === 'codebuddy'
  const companionPath = codebuddy
    ? join(dirname(entryPath), WINDOWS_CODEBUDDY_POST_FILE)
    : getWindowsClaudeHookPayloadPath(entryPath)
  if (
    status.state === 'installed' &&
    (!existsSync(entryPath) ||
      !existsSync(companionPath) ||
      (exeRegistered && !existsSync(getWindowsClaudeHookExecutablePath(entryPath))))
  ) {
    const agent = codebuddy ? 'CodeBuddy' : 'Claude'
    return { ...status, state: 'partial', detail: `Managed ${agent} hook script is missing` }
  }
  return status
}

export function installWindowsClaudeHookFiles(
  entryPath: string,
  payload: string,
  codebuddy: boolean
): void {
  writeManagedScript(
    codebuddy
      ? join(dirname(entryPath), WINDOWS_CODEBUDDY_POST_FILE)
      : getWindowsClaudeHookPayloadPath(entryPath),
    codebuddy ? WINDOWS_CODEBUDDY_JSON_POST_SCRIPT : payload
  )
  writeManagedScript(entryPath, codebuddy ? payload : getWindowsClaudeHookEntry())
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

export async function refreshWindowsClaudeHookFiles(
  entryPath: string,
  payload: string
): Promise<void> {
  await publishBundledWindowsNativeHookExecutable(getWindowsClaudeHookExecutablePath(entryPath), {
    createMissing: false
  })
  // Refresh only surviving entries; creating a missing entry requires installation.
  if (!(await scriptStillExists(entryPath))) {
    return
  }
  // Publish payload first so a failed migration preserves the old single-file hook.
  await restoreManagedScript(getWindowsClaudeHookPayloadPath(entryPath), payload)
  await restoreManagedScript(entryPath, getWindowsClaudeHookEntry())
}

export async function refreshWindowsCodeBuddyHookFile(
  entryPath: string,
  payload: string
): Promise<void> {
  if (!(await scriptStillExists(entryPath))) {
    return
  }
  await publishBundledWindowsNativeHookExecutable(getWindowsClaudeHookExecutablePath(entryPath), {
    createMissing: true
  })
  await restoreManagedScript(
    join(dirname(entryPath), WINDOWS_CODEBUDDY_POST_FILE),
    WINDOWS_CODEBUDDY_JSON_POST_SCRIPT
  )
  await refreshManagedScriptIfPresent(entryPath, payload)
}
