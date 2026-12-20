import {
  invalidateWindowsPathExecutableIfMatch,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync
} from '@orca/process-host/windows-path-executable'
import { withWindowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'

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

export type ResolveGitCommandOptions = GitExecOptions & {
  resolvedBinary?: string
  usesHostGitForWslLinkedWorktree?: boolean
}

export type ResolvedWindowsHostGit = {
  resolvedBinary: string | undefined
  usesHostGitForWslLinkedWorktree: boolean
}

function spawnGitArgs(args: string[], options: GitExecOptions): string[] {
  const withMaintenance =
    options.timeout !== undefined || options.signal !== undefined
      ? withFetchSkipAutoMaintenanceArgs(args)
      : args
  return withBackgroundNoFsmonitorArgs(withMaintenance, options.admissionTier)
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
  options: ResolveGitCommandOptions,
  forceLoginShell = false,
  captureLoginShellOutput = false
): ResolvedCommand {
  // Windows Git in a bridge worktree reads it over 9P without reaching resolveCommand (slice 10).
  assertWslBridgePathOnline(options.cwd)
  if (
    options.usesHostGitForWslLinkedWorktree ??
    usesHostGitForWslLinkedWorktree(options.cwd, options.wslDistro)
  ) {
    // Why: WSL Git resolves a Windows-authored linked-worktree pointer relative to cwd.
    return {
      binary: options.resolvedBinary ?? resolveWindowsPathExecutable('git', options.env),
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
  return resolveGitCommandWithoutProbe(args, options, captureLoginShellOutput)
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

export function resolveGitCommandWithoutProbe(
  args: string[],
  options: ResolveGitCommandOptions,
  captureLoginShellOutput = false
): ResolvedCommand {
  return resolveCommand('git', wslGitArgs(args, options), options.cwd, options.wslDistro, {
    useWslLoginShell: Boolean(options.wslDistro),
    captureLoginShellOutput,
    env: options.env,
    terminationBarrier: Boolean(options.terminationBarrier),
    resolvedBinary: options.resolvedBinary
  })
}

/** Async host-git binary for a WSL-aware run; undefined when Git routes into WSL. */
export async function resolveWindowsHostGitAsync(
  options: Pick<GitExecOptions, 'cwd' | 'wslDistro' | 'env' | 'signal'>
): Promise<ResolvedWindowsHostGit> {
  if (process.platform !== 'win32') {
    return { resolvedBinary: undefined, usesHostGitForWslLinkedWorktree: false }
  }
  assertWslBridgePathOnline(options.cwd)
  // Capture before awaiting PATH lookup so cache expiry/population cannot flip the route mid-call.
  const linkedWorktreeHostGit = usesHostGitForWslLinkedWorktree(options.cwd, options.wslDistro)
  if (!linkedWorktreeHostGit && (options.wslDistro || (options.cwd && parseWslPath(options.cwd)))) {
    return { resolvedBinary: undefined, usesHostGitForWslLinkedWorktree: false }
  }
  return {
    resolvedBinary: await resolveWindowsPathExecutableAsync(
      'git',
      options.env,
      'win32',
      undefined,
      { signal: options.signal }
    ),
    usesHostGitForWslLinkedWorktree: linkedWorktreeHostGit
  }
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

export function invalidateMissingWindowsHostGit(
  error: unknown,
  resolved: ResolvedCommand,
  env?: NodeJS.ProcessEnv
): boolean {
  if (
    process.platform !== 'win32' ||
    resolved.wsl !== null ||
    !error ||
    typeof error !== 'object' ||
    (error as { code?: unknown }).code !== 'ENOENT'
  ) {
    return false
  }
  return invalidateWindowsPathExecutableIfMatch('git', resolved.binary, env)
}

export function disableDirectWslGitAfterSuccessfulFallback(
  wasMissing: boolean,
  resolved: ResolvedCommand
): void {
  if (!wasMissing && resolved.wsl) {
    disableWslGitReadEnvironment(resolved.wsl.distro)
  }
}
