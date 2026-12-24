import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { WindowsClaudeHookHelperCheckReason } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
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
import { probeClaudeCliVersion } from '../cli-capabilities/claude-hook-event-versions'
import { CLAUDE_HOOK_SETTINGS, getManagedScriptPath } from './hook-settings'

const PAYLOAD_FILE_NAME = 'claude-hook-impl.cmd'

type HelperTelemetrySink = (reason: WindowsClaudeHookHelperCheckReason) => void

let helperCheck: Promise<void> | null = null
let helperBlocked = false
let helperTelemetry: HelperTelemetrySink = () => {}

export const isWindowsClaudeHookHelperBlocked = (): boolean => helperBlocked
export const setWindowsClaudeHookHelperBlocked = (blocked: boolean): void => {
  helperBlocked = blocked
}
export const setWindowsClaudeHookHelperTelemetry = (sink: HelperTelemetrySink): void => {
  helperTelemetry = sink
}
export function resetWindowsClaudeHookCheckForTesting(): void {
  helperCheck = null
  helperBlocked = false
}

/** Run the bundled helper once per Windows process so blocked hosts fall back to .cmd quietly. */
export function checkWindowsClaudeHookExecutable(
  entryPath: string,
  waitMs?: number
): Promise<boolean> {
  if (process.platform !== 'win32') {
    return Promise.resolve(false)
  }
  helperCheck ??= (async () => {
    let reason: WindowsClaudeHookHelperCheckReason | null = null
    const exePath = installWindowsClaudeHookExecutable(entryPath)
    if (!exePath) {
      helperBlocked = true
      reason = 'missing'
    } else {
      try {
        const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
        const outcome = await runProcess({
          program: exePath,
          args: [],
          env: systemRoot ? { SystemRoot: systemRoot } : {},
          input: '',
          timeoutMs: 3_000,
          maxOutputBytes: 4_096,
          terminationBarrier: true
        })
        if (outcome.timedOut) {
          reason = 'timeout'
        } else if (
          outcome.signal !== null ||
          outcome.code !== 0 ||
          outcome.stdout.trim() !== '{}'
        ) {
          helperBlocked = true
          reason = 'bad_result'
        }
      } catch (error) {
        helperBlocked = true
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null
        reason =
          code === 'ENOENT'
            ? 'missing'
            : code === 'EACCES' || code === 'EPERM'
              ? 'denied'
              : 'failed_to_start'
      }
    }
    if (reason) {
      try {
        helperTelemetry(reason)
      } catch {
        // Telemetry failure must not block hook installation.
      }
    }
  })()
  return (waitMs === undefined ? helperCheck : withTimeout(helperCheck, waitMs, undefined)).then(
    () => helperBlocked
  )
}

/** Probe Claude's CLI version and, on Windows, wait briefly for the one-shot helper check. */
export async function probeClaudeHookInstall(
  executablePath: string | undefined
): Promise<string | null> {
  const [cliVersion] = await Promise.all([
    executablePath ? probeClaudeCliVersion(executablePath) : null,
    process.platform === 'win32'
      ? checkWindowsClaudeHookExecutable(getManagedScriptPath(CLAUDE_HOOK_SETTINGS), 250)
      : false
  ])
  return cliVersion
}

export function getWindowsClaudeHookPayloadPath(entryPath: string): string {
  return join(dirname(entryPath), PAYLOAD_FILE_NAME)
}

export function getWindowsClaudeHookExecutablePath(entryPath: string): string {
  return join(dirname(entryPath), WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
}

/** Copy bytes unchanged to preserve Authenticode; return null to register the .cmd fallback. */
export function installWindowsClaudeHookExecutable(entryPath: string): string | null {
  if (helperBlocked) {
    return null
  }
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
