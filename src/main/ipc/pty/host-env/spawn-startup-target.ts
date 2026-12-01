import {
  isWslShellName,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { StartupCwdFallback } from '../../../../shared/shell/launch/startup-cwd-fallback'
import {
  resolveTerminalStartupCwd,
  type TerminalStartupCwdMissingDirFallback
} from '../../../../shared/shell/launch/terminal-startup-cwd'
import { isWslUncPath, toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { resolveWslSessionContext } from '../../../daemon/pty-subprocess/wsl-session-context'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  holdPassiveRestoreOfStoppedWslDistro,
  wslHoldReadAnchor as wslHoldReadAnchorNow
} from '../../../daemon/providers/wsl/daemon-wsl-passive-restore-hold'
import { msysDrivePathToWindows } from '../../../../shared/file-access/cross-platform-path'
import { wslUncDirectoryExistsAsync } from '../../../wsl/filesystem/unc-path-access'
import {
  resolveAvailableWindowsTerminalShell,
  WINDOWS_GIT_BASH_SHELL
} from '../../../../shared/shell/launch/windows-terminal-shell'
import { isGitBashAvailableAsync } from '../../../pty/shell-startup/git-bash'
import { getCodexSelectionTargetForPty } from './codex-home'
import { resolveStartupRuntime, type PtySpawnStartupArgs } from './spawn-startup-runtime'
import { probeLocalStartupCwdDirectory } from './startup-cwd-directory-exists'
import { resolveLocalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-pty-options'

export type PtySpawnStartupTarget = {
  cwd: string | undefined
  /** Already proven to exist by the WSL probe. */
  prevalidatedCwd?: string
  startupCwdFallback?: StartupCwdFallback
  correctStartupCwd?: string
  /** The cwd before any fallback; a reattach keeps it as the saved start folder. */
  requestedCwd: string | undefined
  terminalRuntimeOptions: LocalWindowsTerminalRuntimeOptions
  expectedWslDistro: string | null
  codexSelectionTarget: CodexAccountSelectionTarget
  /** Set when this hold read the running list: the provider hold reuses that read, not another spawn's. */
  wslHoldReadAnchor?: number
}

export async function resolvePtySpawnStartupTarget(
  args: PtySpawnStartupArgs
): Promise<PtySpawnStartupTarget> {
  const rawShellCandidate =
    args.plannedPty?.shellOverride ??
    args.shellOverride ??
    args.getSettings?.()?.terminalWindowsShell
  const gitBashAvailable =
    process.platform === 'win32' && rawShellCandidate?.trim() === WINDOWS_GIT_BASH_SHELL
      ? await isGitBashAvailableAsync()
      : undefined
  const { workspace, terminalRuntimeOptions: resolvedRuntime } = resolveStartupRuntime(
    args,
    resolveLocalPtyOptions,
    { gitBashAvailable }
  )
  const startupArgs = workspace
    ? {
        ...args,
        resolveStartupCwd: (
          _id: string | undefined,
          cwd: string | undefined,
          fallback?: TerminalStartupCwdMissingDirFallback
        ) => resolveTerminalStartupCwd(workspace.path, cwd, fallback)
      }
    : args
  const plannedShellOverride = args.plannedPty
    ? (resolveAvailableWindowsTerminalShell(args.plannedPty.shellOverride, gitBashAvailable) ??
      undefined)
    : undefined
  const terminalRuntimeOptions =
    args.plannedPty && plannedShellOverride !== args.plannedPty.shellOverride
      ? { ...resolvedRuntime, shellOverride: plannedShellOverride }
      : resolvedRuntime
  const heldWslDistro =
    args.wslStartHold && !args.preAdopted
      ? resolveWslSessionContext({
          cwd: args.cwd,
          sessionId: args.sessionId,
          shellOverride: terminalRuntimeOptions.shellOverride,
          terminalWindowsWslDistro: terminalRuntimeOptions.terminalWindowsWslDistro
        })?.distro
      : undefined
  // The provider hold reuses this read (and only this spawn's) through the anchor.
  const wslHoldReadAnchor = heldWslDistro ? wslHoldReadAnchorNow() : undefined
  if (args.wslStartHold && wslHoldReadAnchor !== undefined) {
    // E9: whichever provider runs (daemon, degraded or off), and before the cwd probe's `wsl.exe`.
    await holdPassiveRestoreOfStoppedWslDistro(
      { ...args.wslStartHold, wslHoldReadAnchor },
      heldWslDistro
    )
  }
  const startup = args.preAdopted
    ? {
        cwd: args.cwd,
        startupCwdFallback: undefined,
        correctStartupCwd: undefined
      }
    : await resolveStartupCwdWithFallback(startupArgs, terminalRuntimeOptions)
  const expectedWslDistro =
    resolveWslSessionContext({
      cwd: startup.cwd,
      sessionId: args.sessionId,
      shellOverride: terminalRuntimeOptions.shellOverride,
      terminalWindowsWslDistro: terminalRuntimeOptions.terminalWindowsWslDistro
    })?.distro ?? null
  return {
    ...startup,
    requestedCwd: startup.startupCwdFallback
      ? startupArgs.resolveStartupCwd(args.worktreeId, args.cwd)
      : startup.cwd,
    terminalRuntimeOptions,
    expectedWslDistro,
    ...(wslHoldReadAnchor === undefined ? {} : { wslHoldReadAnchor }),
    codexSelectionTarget: getCodexSelectionTargetForPty(
      terminalRuntimeOptions.shellOverride,
      startup.cwd,
      expectedWslDistro
    )
  }
}

/** Reported only for a process proven started at the request's cwd, never for an attach. */
export function startupCwdFallbackOutcome(
  fallback: StartupCwdFallback | undefined,
  result: Pick<PtySpawnResult, 'startupCwdSource' | 'isReattach'>
): StartupCwdFallback | undefined {
  return fallback && result.startupCwdSource === 'request' && result.isReattach !== true
    ? fallback
    : undefined
}

async function resolveStartupCwdWithFallback(
  { worktreeId, resolveStartupCwd, ...args }: PtySpawnStartupArgs,
  runtimeOptions: LocalWindowsTerminalRuntimeOptions
): Promise<
  Pick<
    PtySpawnStartupTarget,
    'cwd' | 'prevalidatedCwd' | 'startupCwdFallback' | 'correctStartupCwd'
  >
> {
  const isPosixStartupCwd = args.cwd?.startsWith('/') === true
  const startupWorkspaceCwd = isPosixStartupCwd ? resolveStartupCwd(worktreeId, '.') : undefined
  const initiallyResolvedStartupCwd = isPosixStartupCwd
    ? resolveStartupCwd(worktreeId, args.cwd)
    : undefined
  // Only a Windows runtime's shell can put a POSIX cwd inside WSL.
  const startupRuntime = process.platform === 'win32' ? runtimeOptions : undefined
  const wslRuntimeOwnsStartupCwd =
    isPosixStartupCwd &&
    (isWslShellName(startupRuntime?.shellOverride) || isWslUncPath(startupWorkspaceCwd ?? ''))
  const startupWslContext = wslRuntimeOwnsStartupCwd
    ? resolveWslSessionContext({
        cwd: startupWorkspaceCwd,
        shellOverride: startupRuntime?.shellOverride,
        terminalWindowsWslDistro: startupRuntime?.terminalWindowsWslDistro
      })
    : undefined
  let prevalidatedCwd: string | undefined
  let wslStartupCwdExists: boolean | null = null
  let wslWorkspaceCwdExists: boolean | null = null
  if (startupWslContext && initiallyResolvedStartupCwd) {
    const validationCwd = toWindowsWslPath(initiallyResolvedStartupCwd, startupWslContext.distro)
    wslStartupCwdExists = isWslUncPath(validationCwd)
      ? await wslUncDirectoryExistsAsync(validationCwd)
      : await probeLocalStartupCwdDirectory(validationCwd)
    if (wslStartupCwdExists === true) {
      prevalidatedCwd = validationCwd
    }
    if (
      wslStartupCwdExists !== true &&
      (!isWslUncPath(validationCwd) || wslStartupCwdExists === false) &&
      startupWorkspaceCwd
    ) {
      wslWorkspaceCwdExists = isWslUncPath(startupWorkspaceCwd)
        ? await wslUncDirectoryExistsAsync(startupWorkspaceCwd)
        : await probeLocalStartupCwdDirectory(startupWorkspaceCwd)
      if (wslWorkspaceCwdExists === true) {
        prevalidatedCwd = startupWorkspaceCwd
      }
    }
  }
  const allowMissingCwdFallback =
    !wslRuntimeOwnsStartupCwd || (wslStartupCwdExists !== true && wslWorkspaceCwdExists === true)
  let didFallbackToWorkspaceRootCwd = false
  let missingCwdProvenAbsent = false
  const probedDirectories = new Map<string, boolean | null>()
  let unprobedDirectory: string | undefined
  const missingDirFallback = (
    onFallbackToWorkspaceRoot?: () => void
  ): TerminalStartupCwdMissingDirFallback => ({
    directoryExists: (path) => {
      const probePath = process.platform === 'win32' ? msysDrivePathToWindows(path) : path
      const verdict =
        startupWslContext && path === initiallyResolvedStartupCwd
          ? wslStartupCwdExists
          : startupWslContext && path === startupWorkspaceCwd
            ? wslWorkspaceCwdExists
            : isWslUncPath(path)
              ? true
              : probedDirectories.get(probePath)
      if (verdict === undefined) {
        unprobedDirectory ??= probePath
      }
      missingCwdProvenAbsent ||= verdict === false
      return verdict === true
    },
    onFallbackToWorkspaceRoot
  })
  if (allowMissingCwdFallback) {
    // Replay synchronous resolution, asynchronously probing each requested folder until no unknown directory remains.
    for (;;) {
      unprobedDirectory = undefined
      resolveStartupCwd(worktreeId, args.cwd, missingDirFallback())
      if (unprobedDirectory === undefined) {
        break
      }
      probedDirectories.set(
        unprobedDirectory,
        await probeLocalStartupCwdDirectory(unprobedDirectory)
      )
    }
  }
  const cwd = resolveStartupCwd(
    worktreeId,
    args.cwd,
    allowMissingCwdFallback
      ? missingDirFallback(() => {
          didFallbackToWorkspaceRootCwd = true
        })
      : undefined
  )
  if (didFallbackToWorkspaceRootCwd && wslWorkspaceCwdExists === true && cwd) {
    prevalidatedCwd = cwd
  }
  return {
    cwd,
    prevalidatedCwd,
    correctStartupCwd: didFallbackToWorkspaceRootCwd && missingCwdProvenAbsent ? cwd : undefined,
    startupCwdFallback: didFallbackToWorkspaceRootCwd && cwd ? { kind: 'worktree', cwd } : undefined
  }
}
