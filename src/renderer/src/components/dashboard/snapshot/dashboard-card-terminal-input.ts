import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { DashboardCardTerminalInput } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import '@/lib/workspace/ownership/connection-context'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { shouldDisableKittyKeyboardForTerminal } from '@/lib/pane-manager/terminal-protocol/terminal-keyboard-protocol'
import { isLocalNativeWindowsConpty } from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { resolveTerminalInputHostPlatformEvidence } from '@/components/terminal-pane/input/terminal-input-host-platform'
import { resolveWindowsShiftEnterEncodingForPane } from '@/components/terminal-pane/input/keyboard/terminal-windows-shift-enter'
import { hasCtrlEnterCsiUAuthorityForPane } from '@/components/terminal-pane/input/keyboard/terminal-ctrl-enter'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { resolveProtectedMultilinePasteOptionsForAgentEvidence } from '@/components/terminal-pane/input/paste/terminal-agent-paste-bracketing'

export type DashboardCardTerminalInputState = Pick<
  AppState,
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'settings'
  | 'sshConnectionStates'
  | 'sshStateByEnvironment'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'removedRuntimeEnvironmentIds'
  | 'paneForegroundAgentByPaneKey'
  | 'agentStatusByPaneKey'
  | 'agentLaunchConfigByPaneKey'
> & { runtimeStatusByEnvironmentId: RuntimeStatuses }

const EMPTY_STATUSES = acceptedAgentStatuses()
const EMPTY_RECORD = {} as Record<string, never>

/** Missing store slices fall back per card instead of throwing and blanking the whole board. */
function withHydratedSlices(
  state: Partial<DashboardCardTerminalInputState>
): DashboardCardTerminalInputState {
  return {
    repos: state.repos ?? [],
    worktreesByRepo: state.worktreesByRepo ?? EMPTY_RECORD,
    detectedWorktreesByRepo: state.detectedWorktreesByRepo ?? EMPTY_RECORD,
    folderWorkspaces: state.folderWorkspaces ?? [],
    projectGroups: state.projectGroups ?? [],
    settings: state.settings ?? null,
    sshConnectionStates: state.sshConnectionStates ?? new Map(),
    sshStateByEnvironment: state.sshStateByEnvironment ?? new Map(),
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId ?? new Map(),
    restoredRuntimeHostIdByWorkspaceSessionKey:
      state.restoredRuntimeHostIdByWorkspaceSessionKey ?? EMPTY_RECORD,
    runtimeEnvironments: state.runtimeEnvironments ?? [],
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated ?? false,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds ?? new Set(),
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey ?? EMPTY_RECORD,
    agentStatusByPaneKey: state.agentStatusByPaneKey ?? EMPTY_STATUSES,
    agentLaunchConfigByPaneKey: state.agentLaunchConfigByPaneKey ?? EMPTY_RECORD
  }
}

/** A paired server's pty can be relayed from its SSH target, whose OS is not the server's. */
function runtimePtyExecutionHostId(
  state: DashboardCardTerminalInputState,
  worktreeId: string,
  runtimeEnvironmentId: string
): ExecutionHostId {
  const worktreeHostId = getExecutionHostIdForWorktree(state, worktreeId)
  return parseExecutionHostId(worktreeHostId)?.kind === 'ssh' &&
    runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId) === runtimeEnvironmentId
    ? worktreeHostId
    : toRuntimeExecutionHostId(runtimeEnvironmentId)
}

/** Resolve host input facts through pane helpers’ pre-transport fallback; the board has no live PtyTransport. */
export function resolveDashboardCardTerminalInput(
  partialState: Partial<DashboardCardTerminalInputState>,
  args: {
    ptyId: string
    worktreeId: string
    paneKey: string
    /** Worktree path — decides WSL vs native Windows for a local pty. */
    cwd: string
    shellOverride: string | null | undefined
    launchAgent: TuiAgent | null | undefined
    clientPlatform: NodeJS.Platform
    userAgent: string
    osRelease: string | undefined
  }
): DashboardCardTerminalInput {
  const state = withHydratedSlices(partialState)
  const sshPty = parseAppSshPtyId(args.ptyId)
  const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(args.ptyId)
  const connectionId =
    sshPty?.connectionId ??
    (runtimeEnvironmentId ? null : getConnectionIdFromState(state, args.worktreeId))
  const executionHostId = sshPty
    ? toSshExecutionHostId(sshPty.connectionId)
    : runtimeEnvironmentId
      ? runtimePtyExecutionHostId(state, args.worktreeId, runtimeEnvironmentId)
      : getExecutionHostIdForWorktree(state, args.worktreeId)
  const windowsPtyContext = {
    userAgent: args.userAgent,
    osRelease: args.osRelease,
    connectionId,
    cwd: args.cwd,
    shellOverride: args.shellOverride,
    executionHostId
  }
  const platformEvidence = resolveTerminalInputHostPlatformEvidence({
    clientPlatform: args.clientPlatform,
    state,
    statuses: state.runtimeStatusByEnvironmentId,
    worktreeId: args.worktreeId,
    transport: {
      getConnectionId: () => connectionId,
      getPtyId: () => args.ptyId,
      getExecutionHostId: () => executionHostId,
      // Match the pane metadata gate so WSL resolves Linux protocols instead of inheriting Windows CSI-u behavior.
      getLocalSessionMetadata: () =>
        connectionId
          ? null
          : {
              ...(args.cwd ? { cwd: args.cwd } : {}),
              ...(args.shellOverride ? { shellOverride: args.shellOverride } : {})
            }
    }
  })
  const protectedPaste = resolveProtectedMultilinePasteOptionsForAgentEvidence({
    isWindowsClient: args.clientPlatform === 'win32',
    hostPlatform: platformEvidence.effective,
    foregroundAgent: state.paneForegroundAgentByPaneKey[args.paneKey]?.agent,
    entry: state.agentStatusByPaneKey.get(args.paneKey)
  })
  return {
    hostPlatform: platformEvidence.effective,
    knownHostPlatform: platformEvidence.known,
    localWindowsConpty: isLocalNativeWindowsConpty(windowsPtyContext),
    ...(args.osRelease === undefined ? {} : { osRelease: args.osRelease }),
    windowsShiftEnterEncoding: resolveWindowsShiftEnterEncodingForPane(state, args.paneKey),
    ...(protectedPaste?.forceBracketedPasteForMultiline
      ? { forceBracketedMultilineTextPaste: true as const }
      : {}),
    ...(protectedPaste?.windowsInputRecordNewline
      ? { windowsInputRecordPasteNewline: protectedPaste.windowsInputRecordNewline }
      : {}),
    ctrlEnterCsiU: hasCtrlEnterCsiUAuthorityForPane(state, args.paneKey),
    kittyKeyboardAdvertised: !shouldDisableKittyKeyboardForTerminal({
      ...windowsPtyContext,
      // Use launch identity for Grok’s ConPTY kitty exception, matching its pane.
      tuiAgent: args.launchAgent ?? null
    })
  }
}
