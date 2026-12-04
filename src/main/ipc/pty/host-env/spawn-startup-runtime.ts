import {
  resolveLocalWindowsTerminalRuntimeOptions,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  resolveTerminalStartupCwd,
  type TerminalStartupCwdMissingDirFallback
} from '../../../../shared/shell/launch/terminal-startup-cwd'
import type { TerminalWorkspaceLaunchScope } from '../../../runtime/orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { resolveWslSessionContext } from '../../../daemon/pty-subprocess/wsl-session-context'
import {
  resolvePlainTerminalWorkspace,
  resolvePlainTerminalProjectRuntime,
  type LaunchScopeRuntimeStore
} from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type {
  LocalPtySettings,
  resolveLocalPtyOptions
} from '../../../workspaces/execution-host/local-project-runtime-pty-options'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import {
  assertPrivateWslCodexHistoryForRestore,
  type WslPrivateHistorySettings
} from '../../../codex/history/shared-store/wsl-private-codex-history'
import { readRegistryDefault } from '../../../wsl/discovery/wsl-default-distro'
import { getCodexSelectionTargetForPty } from './codex-home'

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

export type PtySpawnStartupArgs = {
  worktreeId: string | undefined
  cwd: string | undefined
  /** Its worktree can imply the WSL distro. */
  sessionId: string | undefined
  shellOverride: string | undefined
  /** The PTY an agent launch's command was quoted for. */
  plannedPty?: LocalWindowsTerminalRuntimeOptions
  projectRuntimeSource: PtySpawnProjectRuntimeSource
  /** A known live pane never uses the cwd, so it skips the existence probe. */
  preAdopted: boolean
  getSettings: (() => Parameters<typeof resolveLocalPtyOptions>[0]) | undefined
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

export function resolveStartupRuntime(
  args: Pick<
    PtySpawnStartupArgs,
    | 'projectRuntimeSource'
    | 'preAdopted'
    | 'plannedPty'
    | 'worktreeId'
    | 'shellOverride'
    | 'getSettings'
  >,
  resolveOptions: typeof resolveLocalPtyOptions,
  options?: Parameters<typeof resolveLocalPtyOptions>[4]
) {
  const source = args.projectRuntimeSource
  // A live pane and a quoted launch already own their runtime; only a fresh plain start derives it.
  const workspace =
    source.kind === 'store'
      ? args.preAdopted || args.plannedPty
        ? source.workspace
        : resolvePlainTerminalWorkspace(
            source.store,
            args.worktreeId,
            source.connectionId,
            source.workspace
          )
      : undefined
  const terminalRuntimeOptions =
    args.plannedPty ??
    resolveOptions(
      args.getSettings?.(),
      args.preAdopted
        ? undefined
        : source.kind === 'sent'
          ? source.projectRuntime
          : resolvePlainTerminalProjectRuntime(
              source.store,
              args.worktreeId,
              workspace,
              source.tabId,
              source.connectionId
            ),
      args.shellOverride,
      process.env.COMSPEC || 'powershell.exe',
      options
    )
  return { workspace, terminalRuntimeOptions }
}

/** Inspect host-owned evidence before any running-list or workspace filesystem probe. */
export function assertPrivateHistoryForLocalPtyRestore(
  args: Pick<
    PtySpawnStartupArgs,
    | 'projectRuntimeSource'
    | 'preAdopted'
    | 'plannedPty'
    | 'worktreeId'
    | 'shellOverride'
    | 'cwd'
    | 'sessionId'
    | 'resolveStartupCwd'
  >,
  settings: (LocalPtySettings & WslPrivateHistorySettings) | undefined
): Promise<void> | undefined {
  if (
    process.platform !== 'win32' ||
    !settings ||
    settings.codexShareHistoryAcrossAccounts !== false ||
    !Object.values(settings.activeCodexManagedAccountIdsByRuntime?.wsl ?? {}).some(Boolean) ||
    args.preAdopted
  ) {
    return
  }
  const { workspace, terminalRuntimeOptions } = resolveStartupRuntime(
    { ...args, getSettings: () => settings },
    (settings, projectRuntime, requestedShellOverride, fallbackHostShell) =>
      resolveLocalWindowsTerminalRuntimeOptions({
        settings,
        projectRuntime,
        requestedShellOverride,
        fallbackHostShell
      })
  )
  const cwd =
    (workspace
      ? resolveTerminalStartupCwd(workspace.path, args.cwd)
      : args.resolveStartupCwd(args.worktreeId, args.cwd)) ?? args.cwd
  const context = resolveWslSessionContext({
    cwd,
    sessionId: args.sessionId,
    shellOverride: terminalRuntimeOptions.shellOverride,
    terminalWindowsWslDistro: terminalRuntimeOptions.terminalWindowsWslDistro,
    discoverDefault: false
  })
  const target = getCodexSelectionTargetForPty(
    terminalRuntimeOptions.shellOverride,
    cwd,
    context?.distro
  )
  if (target.runtime === 'wsl' && !target.wslDistro) {
    return readRegistryDefault().then((registered) =>
      assertPrivateWslCodexHistoryForRestore(settings, {
        runtime: 'wsl',
        wslDistro: registered === 'unreadable' ? null : registered.distro
      })
    )
  }
  return assertPrivateWslCodexHistoryForRestore(settings, target)
}
