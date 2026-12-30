import {
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync
} from '@orca/process-host/windows-path-executable'
import { withWindowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'

import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isWslDirectGitReadCommand } from '../../../../shared/git/commands/git-command-classification'
import { withFetchSkipAutoMaintenanceArgs } from '../../../../shared/git/fetch/git-fetch-auto-maintenance'
import { withBackgroundNoFsmonitorArgs } from '../../../../shared/git/compatibility/git-background-fsmonitor-args'
import {
  disableWslGitReadEnvironment,
  getWslGitReadEnvironment,
  invalidateWslGitReadEnvironment,
  isWslGitReadEnvironmentSettled,
  peekWslGitReadEnvironment,
  WSL_GIT_READ_ENVIRONMENT_WAIT_MS
} from './wsl-git-read-environment'
import { usesHostGitForWslLinkedWorktree } from './wsl-linked-worktree-git-routing'
import { withWslWindowsCheckoutGitConfig } from './wsl-windows-checkout-git-config'
import {
  resolveCommand,
  WSL_DIRECT_GIT_FORWARDED_ENV,
  type ResolvedCommand
} from './wsl-command-resolution'
import type { GitExecOptions } from '../git-exec-options'

function spawnGitArgs(args: string[], options: GitExecOptions): string[] {
  const withMaintenance =
    options.timeout !== undefined || options.signal !== undefined
      ? withFetchSkipAutoMaintenanceArgs(args)
      : args
  return options.useConfiguredFsmonitor
    ? withMaintenance
    : withBackgroundNoFsmonitorArgs(withMaintenance, options.admissionTier)
}

// Linux Git needs Windows-checkout settings; classify original args and inject only at spawn.
function wslGitArgs(args: string[], options: GitExecOptions): string[] {
  return withWslWindowsCheckoutGitConfig(
    spawnGitArgs(args, options),
    options.cwd,
    options.wslDistro
  )
}

export function resolveGitCommand(
  args: string[],
  options: GitExecOptions,
  forceLoginShell = false,
  captureLoginShellOutput = false,
  skipWindowsPathResolution = false
): ResolvedCommand {
  // Windows Git in a bridge worktree reads it over 9P without reaching resolveCommand.
  assertWslBridgePathOnline(options.cwd)
  if (usesHostGitForWslLinkedWorktree(options.cwd, options.wslDistro)) {
    // Why: WSL Git resolves a Windows-authored linked-worktree pointer relative to cwd.
    return {
      binary: skipWindowsPathResolution ? 'git' : resolveWindowsPathExecutable('git', options.env),
      args: withWindowsLongPathGitArgs(spawnGitArgs(args, options)),
      cwd: options.cwd,
      wsl: null,
      wslMode: null
    }
  }
  const distro = directWslGitReadDistro(args, options, forceLoginShell)
  if (distro) {
    const environment = peekWslGitReadEnvironment(distro)
    if (environment) {
      return resolveCommand('git', wslGitArgs(args, options), options.cwd, distro, {
        wslGitReadEnvironment: environment,
        env: options.env,
        terminationBarrier: Boolean(options.terminationBarrier)
      })
    }
    void getWslGitReadEnvironment(distro)
  }
  return resolveGitCommandWithoutProbe(
    args,
    options,
    captureLoginShellOutput,
    skipWindowsPathResolution
  )
}

async function withAsyncWindowsGitBinary(
  resolved: ResolvedCommand,
  env?: NodeJS.ProcessEnv
): Promise<ResolvedCommand> {
  if (process.platform !== 'win32' || resolved.wsl !== null) {
    return resolved
  }
  return { ...resolved, binary: await resolveWindowsPathExecutableAsync('git', env) }
}

/** Async counterpart of `resolveGitCommand` that avoids main-thread sync PATH probing on Windows. */
export function resolveGitCommandAsync(
  args: string[],
  options: GitExecOptions,
  forceLoginShell = false,
  captureLoginShellOutput = false
): Promise<ResolvedCommand> {
  const resolved = resolveGitCommand(args, options, forceLoginShell, captureLoginShellOutput, true)
  return withAsyncWindowsGitBinary(resolved, options.env)
}

/** Infer the direct-read distro from overrides or UNC cwd so plain reads can bypass login rc output. */
function directWslGitReadDistro(
  args: string[],
  options: GitExecOptions,
  forceLoginShell: boolean
): string | null {
  if (forceLoginShell || !shouldAttemptWslDirectGit(args, options)) {
    return null
  }
  return wslDistroForCommand(options.cwd, options.wslDistro)
}

function shouldAttemptWslDirectGit(args: string[], options: GitExecOptions): boolean {
  return Boolean(
    process.platform === 'win32' &&
    // Known reads need no login environment; explicit callers may also opt in.
    (options.preferWslDirectGit || isWslDirectGitReadCommand(args)) &&
    !options.useConfiguredSshCommandForNetwork &&
    !Object.entries(options.env ?? {}).some(
      ([key, value]) =>
        key.startsWith('GIT_') &&
        !WSL_DIRECT_GIT_FORWARDED_ENV.includes(key) &&
        value !== process.env[key]
    )
  )
}

/** Wait once per distro for direct-read setup, bounded so cold or wedged WSL falls back to a login shell. */
export function pendingWslDirectGitReadEnvironment(
  args: string[],
  options: GitExecOptions
): Promise<unknown> | null {
  // Return null for settled/aborted probes: even awaiting a resolved promise would defer native spawning.
  const distro = directWslGitReadDistro(args, options, false)
  if (!distro || isWslGitReadEnvironmentSettled(distro) || options.signal?.aborted) {
    return null
  }
  // Absorb probe failures so setup cannot fail the read.
  return withTimeout(
    waitForPromiseWithSignal(getWslGitReadEnvironment(distro), options.signal),
    WSL_GIT_READ_ENVIRONMENT_WAIT_MS,
    null
  )
}

function buildGitCommandWithoutProbe(
  args: string[],
  options: GitExecOptions,
  captureLoginShellOutput: boolean,
  skipWindowsPathResolution: boolean
): ResolvedCommand {
  return resolveCommand('git', wslGitArgs(args, options), options.cwd, options.wslDistro, {
    useWslLoginShell: Boolean(options.wslDistro),
    wslCheckpointIdentity: options.wslCheckpointIdentity,
    captureLoginShellOutput,
    env: options.env,
    terminationBarrier: Boolean(options.terminationBarrier),
    ...(skipWindowsPathResolution ? { skipWindowsPathResolution: true } : {})
  })
}

export function resolveGitCommandWithoutProbe(
  args: string[],
  options: GitExecOptions,
  captureLoginShellOutput = false,
  skipWindowsPathResolution = false
): ResolvedCommand {
  return buildGitCommandWithoutProbe(
    args,
    options,
    captureLoginShellOutput,
    skipWindowsPathResolution
  )
}

export function resolveGitCommandWithoutProbeAsync(
  args: string[],
  options: GitExecOptions,
  captureLoginShellOutput = false
): Promise<ResolvedCommand> {
  return withAsyncWindowsGitBinary(
    buildGitCommandWithoutProbe(args, options, captureLoginShellOutput, true),
    options.env
  )
}

function isDirectWslGitNotFound(error: unknown, resolved: ResolvedCommand): boolean {
  if (resolved.wslMode !== 'direct-git' || !error || typeof error !== 'object') {
    return false
  }
  const { code, stderr } = error as { code?: unknown; stderr?: unknown }
  const message = typeof stderr === 'string' ? stderr : String(stderr ?? '')
  return code === 127 && (message.includes('not found') || message.includes('No such file'))
}

export function directWslGitExitCode(error: unknown, resolved: ResolvedCommand): number | null {
  if (resolved.wslMode !== 'direct-git' || !error || typeof error !== 'object') {
    return null
  }
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : null
}

// A WSL login shell can itself exit 2. Only Git's missing-ref diagnostic confirms absence.
export function isMissingShowRef(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const { code, stderr } = error as { code?: unknown; stderr?: unknown }
  return code === 2 && /(?:^|\n)error: reference does not exist$/u.test(String(stderr).trimEnd())
}

/** Quiet exit 1 is Git control flow; WSL launch errors include diagnostics and may need shell fallback. */
export function isQuietGitControlFlowExit(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const record = error as Record<string, unknown>
  if (record.code !== 1) {
    return false
  }
  const stderr = record.stderr
  return stderr !== undefined && stderr !== null && String(stderr).trim().length === 0
}

export function invalidateMissingDirectWslGit(error: unknown, resolved: ResolvedCommand): boolean {
  const isMissing = isDirectWslGitNotFound(error, resolved)
  if (isMissing && resolved.wsl) {
    invalidateWslGitReadEnvironment(resolved.wsl.distro)
  }
  return isMissing
}

export function disableDirectWslGitAfterSuccessfulFallback(
  wasMissing: boolean,
  resolved: ResolvedCommand
): void {
  if (!wasMissing && resolved.wsl) {
    disableWslGitReadEnvironment(resolved.wsl.distro)
  }
}
