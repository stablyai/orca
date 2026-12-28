import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import {
  isWslShellName,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../shared/shell/launch/local-windows-terminal-runtime'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import type { StartupCwdFallback } from '../../../shared/shell/launch/startup-cwd-fallback'
import {
  resolveTerminalStartupCwd,
  type TerminalStartupCwdMissingDirFallback
} from '../../../shared/shell/launch/terminal-startup-cwd'
import type { TerminalWorkspaceLaunchScope } from '../../runtime/orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { isWslUncPath, toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import type { CodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { resolveWslSessionContext } from '../../daemon/pty-subprocess/wsl-session-context'
import {
  resolvePlainTerminalWorkspace,
  resolvePlainTerminalProjectRuntime,
  type LaunchScopeRuntimeStore
} from '../../workspaces/execution-host/local-project-runtime-resolution'
import { resolveLocalPtyOptions } from '../../workspaces/execution-host/local-project-runtime-pty-options'
import type { PtySpawnOptions } from '../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../providers/pty/spawn-result'
import {
  holdSpawnStartOfStoppedWslDistro,
  unnamedWslShellHoldDistro
} from '../../daemon/providers/wsl/daemon-wsl-passive-restore-hold'
import { msysDrivePathToWindows } from '../../../shared/file-access/cross-platform-path'
import { wslUncDirectoryExistsAsync } from '../../wsl/filesystem/unc-path-access'
import {
  isWindowsGitBashShell,
  resolveAvailableWindowsTerminalShell
} from '../../../shared/shell/launch/windows-terminal-shell'
import { isGitBashAvailableAsync } from '../shell-startup/git-bash'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { checkedFloatingTerminalStartCwd } from '../../workspaces/paths/floating-workspace-directory'
import { getCodexSelectionTargetForPty } from './codex-home'
import { probeLocalStartupCwdDirectory } from './startup-cwd-directory-exists'

// Window runtime comes from the renderer; host runtime comes from persistence.
export type PtySpawnProjectRuntimeSource =
  | { kind: 'sent'; projectRuntime: ProjectExecutionRuntimeResolution | undefined }
  | {
      kind: 'store'
      store: LaunchScopeRuntimeStore | undefined
      workspace?: TerminalWorkspaceLaunchScope
      connectionId?: string | null
      tabId?: string
    }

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
  /** Resolved once for local Windows Git Bash spawns so later spawn steps reuse it. */
  gitBashAvailable?: boolean
  /** Set when this hold read the running list: the provider hold reuses that read, not another spawn's. */
  wslHoldReadAnchor?: number
}

type PtySpawnStartupArgs = {
  worktreeId: string | undefined
  cwd: string | undefined
  /** Its worktree can imply the WSL distro. */
  sessionId: string | undefined
  connectionId?: string | null
  shellOverride: string | undefined
  /** The PTY an agent launch's command was quoted for. */
  plannedPty?: LocalWindowsTerminalRuntimeOptions
  projectRuntimeSource: PtySpawnProjectRuntimeSource
  /** A known live pane never uses the cwd, so it skips the existence probe. */
  preAdopted: boolean
  getSettings:
    | (() =>
        | (NonNullable<Parameters<typeof resolveLocalPtyOptions>[0]> &
            Partial<Pick<GlobalSettings, 'floatingTerminalCwd' | 'floatingTerminalTrustedCwds'>>)
        | undefined)
    | undefined
  resolveStartupCwd: (
    worktreeId: string | undefined,
    cwd: string | undefined,
    missingDirFallback?: TerminalStartupCwdMissingDirFallback
  ) => string | undefined
  /** A restore or background start the user did not ask for; held here, before any provider or cwd probe can boot WSL. */
  wslStartHold?: Pick<
    PtySpawnOptions,
    'wslPassiveRestore' | 'wslBackgroundStart' | 'sessionId' | 'isNewSession' | 'attachOnly'
  >
}

async function checkedStartCwd(
  { worktreeId, cwd, getSettings, wslStartHold }: PtySpawnStartupArgs,
  isRemoteConnection: boolean
): Promise<string | undefined> {
  const settings = getSettings?.()
  return cwd && settings && worktreeId === FLOATING_TERMINAL_WORKTREE_ID && !isRemoteConnection
    ? checkedFloatingTerminalStartCwd(settings, cwd, !wslStartHold)
    : cwd
}

export async function resolvePtySpawnStartupTarget(
  args: PtySpawnStartupArgs
): Promise<PtySpawnStartupTarget> {
  const source = args.projectRuntimeSource
  // A live pane and a quoted launch already own their runtime; only a fresh plain start derives it.
  const workspace =
    source.kind === 'store'
      ? args.preAdopted || args.plannedPty
        ? source.workspace
        : resolvePlainTerminalWorkspace(
            source.store,
            args.worktreeId && physicalWorkspaceOf(args.worktreeId),
            source.connectionId,
            source.workspace
          )
      : undefined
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
  const isRemoteConnection = Boolean(
    args.connectionId ?? (source.kind === 'store' ? source.connectionId : undefined)
  )
  const rawTerminalRuntimeOptions = args.plannedPty
    ? args.plannedPty
    : resolveLocalPtyOptions(
        args.getSettings?.(),
        args.preAdopted
          ? undefined
          : source.kind === 'sent'
            ? source.projectRuntime
            : resolvePlainTerminalProjectRuntime(
                source.store,
                args.worktreeId && physicalWorkspaceOf(args.worktreeId),
                workspace,
                source.tabId,
                source.connectionId
              ),
        args.shellOverride,
        { deferGitBashFallback: true }
      )
  const startHold = args.wslStartHold && !args.preAdopted ? args.wslStartHold : undefined
  const namedWslDistro = startHold
    ? resolveWslSessionContext({
        cwd: args.cwd,
        sessionId: args.sessionId,
        ...rawTerminalRuntimeOptions
      })?.distro
    : undefined
  // A WSL shell naming no distro, before the distro list is known, still lands in the default.
  const heldWslDistro =
    namedWslDistro ??
    (process.platform === 'win32' && isWslShellName(rawTerminalRuntimeOptions.shellOverride)
      ? await unnamedWslShellHoldDistro(startHold)
      : undefined)
  // Holds a passive start of a stopped distro, whichever provider runs (daemon, degraded or off), and before the cwd probe's `wsl.exe`.
  const wslHoldReadAnchor = await holdSpawnStartOfStoppedWslDistro(
    args.wslStartHold && !args.preAdopted ? { ...args.wslStartHold, cwd: args.cwd } : undefined,
    heldWslDistro
  )
  // An attach needs no folder check, whose `wsl.exe` would boot the distro the hold let it past.
  const startup = args.preAdopted
    ? { cwd: args.cwd }
    : args.wslStartHold?.attachOnly
      ? { cwd: startupArgs.resolveStartupCwd(args.worktreeId, args.cwd) }
      : await resolveStartupCwdWithFallback(
          { ...startupArgs, cwd: await checkedStartCwd(args, isRemoteConnection) },
          rawTerminalRuntimeOptions
        )
  const expectedWslDistro =
    resolveWslSessionContext({
      cwd: startup.cwd,
      sessionId: args.sessionId,
      ...rawTerminalRuntimeOptions
    })?.distro ?? null
  const codexSelectionTarget = getCodexSelectionTargetForPty(
    rawTerminalRuntimeOptions.shellOverride,
    startup.cwd,
    expectedWslDistro
  )
  // Check Git Bash only for local Windows host shells after SSH and WSL routing settle.
  const rawShellOverride = rawTerminalRuntimeOptions.shellOverride
  const gitBashAvailable =
    process.platform === 'win32' &&
    !isRemoteConnection &&
    expectedWslDistro === null &&
    codexSelectionTarget.runtime !== 'wsl' &&
    isWindowsGitBashShell(rawShellOverride)
      ? await isGitBashAvailableAsync()
      : undefined
  const resolvedShellOverride =
    resolveAvailableWindowsTerminalShell(rawShellOverride, gitBashAvailable) ?? rawShellOverride
  const terminalRuntimeOptions =
    resolvedShellOverride === rawShellOverride
      ? rawTerminalRuntimeOptions
      : { ...rawTerminalRuntimeOptions, shellOverride: resolvedShellOverride }
  return {
    ...startup,
    requestedCwd: startup.startupCwdFallback
      ? startupArgs.resolveStartupCwd(args.worktreeId, args.cwd)
      : startup.cwd,
    terminalRuntimeOptions,
    expectedWslDistro,
    ...(gitBashAvailable === undefined ? {} : { gitBashAvailable }),
    ...(wslHoldReadAnchor === undefined ? {} : { wslHoldReadAnchor }),
    codexSelectionTarget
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

type StartupCwdArgs = Pick<PtySpawnStartupArgs, 'cwd' | 'worktreeId' | 'resolveStartupCwd'>

export async function resolveStartupCwdWithFallback(
  { worktreeId, resolveStartupCwd, ...args }: StartupCwdArgs,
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
