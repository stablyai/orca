import { existsSync, readFileSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import { getLockedExecutableAsidePath } from '../../agent-hooks/installation/scripts/locked-executable-rename'
import {
  restoreManagedScript,
  scriptStillExists
} from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookEnvironmentGuardLines,
  WINDOWS_HOOK_STDIN_DRAIN_COMMAND
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  resolveBundledWindowsNativeHookExecutable,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE
} from '../../agent-hooks/installation/commands/windows-native-hook-executable'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import { publishBundledWindowsNativeHookExecutable } from '../../agent-hooks/installation/scripts/windows-native-hook-publish'
import { WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD } from '../../agent-hooks/installation/scripts/claude-background-job-guard'
import {
  isWindowsClaudeHookHelperBlocked,
  recordWindowsClaudeHookHelperProblem,
  setWindowsHookHelperPostUnsupported
} from './windows-hook-helper-state'

const PAYLOAD_FILE_NAME = 'claude-hook-impl.cmd'
const HELPER_CHECK_TIMEOUT_MS = 3_000

let helperCheck: Promise<void> | null = null
let placedExecutablePath: string | null = null

/** Copy and test-run `orca-agent-hook.exe post` once per Windows process before writing scripts. */
function checkWindowsHookHelperExecutable(exePath: string): Promise<void> {
  return (helperCheck ??= (async () => {
    placedExecutablePath = exePath
    try {
      await rm(getLockedExecutableAsidePath(exePath), { force: true }).catch(() => undefined)
      await publishBundledWindowsNativeHookExecutable(exePath, { createMissing: true })
      if (!(await scriptStillExists(exePath))) {
        return recordWindowsClaudeHookHelperProblem('missing')
      }
      const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
      const out = await runProcess({
        program: exePath,
        args: ['post'],
        env: systemRoot ? { SystemRoot: systemRoot } : {},
        input: '',
        timeoutMs: HELPER_CHECK_TIMEOUT_MS,
        maxOutputBytes: 4_096,
        terminationBarrier: true
      })
      if (out.timedOut) {
        recordWindowsClaudeHookHelperProblem('timeout')
      } else if (
        out.signal === null &&
        out.code === WINDOWS_NATIVE_HOOK_HANDLED_EXIT_CODE &&
        !out.stdoutTruncated &&
        out.stdout.trim() === ''
      ) {
        setWindowsHookHelperPostUnsupported(false)
      } else if (
        out.signal === null &&
        out.code === 0 &&
        !out.stdoutTruncated &&
        out.stdout.trim() === '{}'
      ) {
        // Older helper lacks `post`: keep curl in scripts, keep direct exe for Claude.
        setWindowsHookHelperPostUnsupported(true)
      } else {
        recordWindowsClaudeHookHelperProblem('bad_result')
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null
      recordWindowsClaudeHookHelperProblem(
        code === 'ENOENT'
          ? 'missing'
          : code === 'EACCES' || code === 'EPERM'
            ? 'denied'
            : 'failed_to_start'
      )
    }
  })())
}

/** Await the once-per-start Windows helper check before writing or refreshing managed hook scripts. */
export async function ensureWindowsHookHelperChecked(options?: {
  onlyIfHooksDirExists?: boolean
}): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  const exePath = getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
  if (
    options?.onlyIfHooksDirExists &&
    !(await scriptStillExists(dirname(exePath)).catch(() => false))
  ) {
    return
  }
  if (
    !helperCheck &&
    !resolveBundledWindowsNativeHookExecutable() &&
    !(await scriptStillExists(exePath).catch(() => false))
  ) {
    return
  }
  const check = checkWindowsHookHelperExecutable(exePath)
  const result = await withTimeout<void | 'timeout'>(check, HELPER_CHECK_TIMEOUT_MS, 'timeout')
  if (result === 'timeout') {
    recordWindowsClaudeHookHelperProblem('timeout')
  }
}

export function getWindowsClaudeHookPayloadPath(entryPath: string): string {
  return join(dirname(entryPath), PAYLOAD_FILE_NAME)
}

export function getWindowsClaudeHookExecutablePath(entryPath: string): string {
  return join(dirname(entryPath), WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
}

/** Copy bytes unchanged to preserve Authenticode; return null to register the .cmd fallback. */
export function installWindowsClaudeHookExecutable(entryPath: string): string | null {
  if (isWindowsClaudeHookHelperBlocked()) {
    return null
  }
  const destination = getWindowsClaudeHookExecutablePath(entryPath)
  if (placedExecutablePath !== destination) {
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
  }
  // Existing executable builds all support the claude command.
  return existsSync(destination) ? destination : null
}

export function getWindowsClaudeHookFileStatus(
  status: AgentHookInstallStatus,
  entryPath: string,
  exeRegistered: boolean
): AgentHookInstallStatus {
  if (
    status.state === 'installed' &&
    (!existsSync(entryPath) ||
      !existsSync(getWindowsClaudeHookPayloadPath(entryPath)) ||
      (exeRegistered && !existsSync(getWindowsClaudeHookExecutablePath(entryPath))))
  ) {
    return { ...status, state: 'partial', detail: 'Managed Claude hook script is missing' }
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
    buildWindowsCmdPaneEarlyExitLine({ acceptScrubSafeAlias: true, fallbackStdout: '{}' }),
    `set "ORCA_CLAUDE_HOOK_IMPL=%~dp0${PAYLOAD_FILE_NAME}"`,
    'if not exist "%ORCA_CLAUDE_HOOK_IMPL%" goto :missing_impl',
    // Transfer control without CALL's second expansion of percent signs in the path.
    // A payload that exists but cannot start (locked, quarantined) falls through to the neutral reply.
    '"%ORCA_CLAUDE_HOOK_IMPL%"',
    ':missing_impl',
    'echo {}',
    // Require canonical ORCA_PANE_KEY before draining stdin so alias-only callers return immediately.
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
