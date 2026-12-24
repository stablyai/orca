import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { WindowsClaudeHookHelperCheckResult } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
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
import { claudeAcceptsExecFormHooks } from '../cli-capabilities/claude-hook-event-versions'
import {
  findManagedEventHookForms,
  type ClaudeCompatibleHookSettings,
  type NativeHookFormOptions
} from './hook-settings'
import { getInstalledManagedEventHookForms } from './claude-managed-event-hook'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'

const PAYLOAD_FILE_NAME = 'claude-hook-impl.cmd'
const WINDOWS_HELPER_PROBE_TIMEOUT_MS = 3_000
const WINDOWS_HELPER_PROBE_MAX_OUTPUT_BYTES = 4_096

export type WindowsClaudeHookHelperState = 'ok' | 'blocked' | 'unknown'
type HelperTelemetrySink = (result: WindowsClaudeHookHelperCheckResult) => void

let windowsHookHelperCheck: Promise<WindowsClaudeHookHelperState> | null = null
let helperTelemetrySink: HelperTelemetrySink | null = null
let pendingHelperTelemetryResult: WindowsClaudeHookHelperCheckResult | null = null

export function setWindowsClaudeHookHelperTelemetry(sink: HelperTelemetrySink | null): void {
  helperTelemetrySink = sink
  if (sink && pendingHelperTelemetryResult) {
    const result = pendingHelperTelemetryResult
    pendingHelperTelemetryResult = null
    sink(result)
  }
}

export function resetWindowsClaudeHookCheckForTesting(): void {
  windowsHookHelperCheck = null
  pendingHelperTelemetryResult = null
}

function classifySpawnError(error: unknown): WindowsClaudeHookHelperCheckResult {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : null
  return code === 'ENOENT'
    ? 'missing'
    : code === 'EACCES' || code === 'EPERM'
      ? 'denied'
      : code === 'ENOEXEC'
        ? 'invalid_image'
        : 'spawn_error'
}

async function probeWindowsClaudeHookExecutable(
  entryPath: string
): Promise<{ state: WindowsClaudeHookHelperState; result: WindowsClaudeHookHelperCheckResult }> {
  const exePath = installWindowsClaudeHookExecutable(entryPath)
  if (!exePath) {
    return {
      state: 'blocked',
      result: resolveBundledWindowsNativeHookExecutable() ? 'missing' : 'unavailable'
    }
  }
  try {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
    const outcome = await runProcess({
      program: exePath,
      args: [],
      env: systemRoot ? { SystemRoot: systemRoot } : {},
      input: '',
      timeoutMs: WINDOWS_HELPER_PROBE_TIMEOUT_MS,
      maxOutputBytes: WINDOWS_HELPER_PROBE_MAX_OUTPUT_BYTES,
      terminationBarrier: true
    })
    return outcome.timedOut
      ? { state: 'unknown', result: 'timeout' }
      : outcome.signal !== null
        ? { state: 'blocked', result: 'signal' }
        : outcome.code !== 0
          ? { state: 'blocked', result: 'nonzero_exit' }
          : outcome.stdout.trim() === '{}'
            ? { state: 'ok', result: 'ok' }
            : { state: 'blocked', result: 'bad_reply' }
  } catch (error) {
    return { state: 'blocked', result: classifySpawnError(error) }
  }
}

/** Run the bundled helper once per Windows process so blocked hosts fall back to .cmd quietly. */
export function checkWindowsClaudeHookExecutable(
  entryPath: string,
  waitMs?: number
): Promise<WindowsClaudeHookHelperState> {
  if (process.platform !== 'win32') {
    return Promise.resolve('unknown')
  }
  windowsHookHelperCheck ??= probeWindowsClaudeHookExecutable(entryPath).then(
    ({ state, result }) => {
      try {
        if (helperTelemetrySink) {
          helperTelemetrySink(result)
        } else {
          pendingHelperTelemetryResult = result
        }
      } catch {
        // Telemetry failure must not block hook installation.
      }
      return state
    }
  )
  return waitMs === undefined
    ? windowsHookHelperCheck
    : withTimeout(windowsHookHelperCheck, waitMs, 'unknown')
}

export function resolveWindowsClaudeHookTarget(
  usesWindowsEntry: boolean,
  config: HooksConfig,
  scriptPath: string,
  settings: ClaudeCompatibleHookSettings,
  plan: ClaudeManagedHookPlan,
  options: { claudeVersion?: string; windowsNativeHook?: WindowsClaudeHookHelperState }
): { exePath: string | null; form: NativeHookFormOptions } {
  if (!usesWindowsEntry) {
    return { exePath: null, form: {} }
  }
  const execForm = claudeAcceptsExecFormHooks(options.claudeVersion)
  const { windowsNativeHook } = options
  if (windowsNativeHook === 'blocked') {
    return { exePath: null, form: { execForm } }
  }
  if (windowsNativeHook === undefined) {
    return { exePath: installWindowsClaudeHookExecutable(scriptPath), form: { execForm } }
  }
  const exePath = getWindowsClaudeHookExecutablePath(scriptPath)
  if (!existsSync(exePath)) {
    return { exePath: null, form: { execForm } }
  }
  if (windowsNativeHook === 'ok') {
    return { exePath, form: { execForm } }
  }
  const events = plan.install.map((event) => event.eventName)
  const { matchedForms } = findManagedEventHookForms(config, events, (eventName) =>
    getInstalledManagedEventHookForms(eventName, scriptPath, settings, exePath)
  )
  if (!matchedForms.some((form) => form > 0)) {
    return { exePath: null, form: { execForm } }
  }
  const guarded = matchedForms.includes(2) && !matchedForms.includes(1)
  return { exePath, form: guarded ? { execForm, guarded: true } : { execForm } }
}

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
