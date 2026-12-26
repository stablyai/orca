import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  isLocalNativeWindowsConpty,
  resolveWindowsShellOverride
} from '@/lib/pane-manager/terminal-protocol/windows-pty-compatibility'
import { resolveWindowsShellStartupFamily } from '../../../../../shared/shell/launch/windows-terminal-shell'
import type { PaneCwdMap } from '../layout/split/resolve-split-cwd'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

type TerminalTabShellState = {
  tabsByWorktree: Record<
    string,
    readonly { id: string; shellOverride?: string | null }[] | undefined
  >
  settings?: { terminalWindowsShell?: string | null } | null
  paneForegroundAgentByPaneKey?: Record<
    string,
    { agent?: string | null; shellForeground?: boolean } | undefined
  >
  agentStatusByPaneKey?: ReadonlyMap<string, { state: string }>
}

export type TerminalPaneConptyState = Parameters<typeof getConnectionIdFromState>[0] &
  WorktreeRuntimeOwnerState &
  TerminalTabShellState

type TerminalPaneConptyTransport = Pick<
  PtyTransport,
  'getPtyId' | 'getConnectionId' | 'getLocalSessionMetadata'
>

type TerminalPaneConptyArgs = {
  isWindows: boolean
  userAgent: string
  state: TerminalPaneConptyState
  worktreeId: string
  tabId: string
  paneId: number
  paneCwd: PaneCwdMap
  fallbackCwd: string
  transport: TerminalPaneConptyTransport | null
}

export function isTerminalPaneLocalWindowsConpty({
  isWindows,
  userAgent,
  state,
  worktreeId,
  tabId,
  paneId,
  paneCwd,
  fallbackCwd,
  transport
}: TerminalPaneConptyArgs): boolean {
  if (!isWindows) {
    return false
  }

  const ptyId = transport?.getPtyId() ?? null
  if (isRemoteRuntimePtyId(ptyId)) {
    return false
  }

  const sessionMetadata = transport?.getLocalSessionMetadata?.()
  const hasLiveLocalSession =
    ptyId !== null && sessionMetadata !== null && sessionMetadata !== undefined
  const transportConnectionId = transport?.getConnectionId?.()
  const connectionId = hasLiveLocalSession
    ? null
    : transportConnectionId === undefined
      ? getConnectionIdFromState(state, worktreeId)
      : transportConnectionId
  const tabShellOverride = state.tabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === tabId
  )?.shellOverride
  const executionHostId: ExecutionHostId = hasLiveLocalSession
    ? LOCAL_EXECUTION_HOST_ID
    : getExecutionHostIdForWorktree(state, worktreeId)

  return isLocalNativeWindowsConpty({
    userAgent,
    connectionId,
    cwd: sessionMetadata?.cwd ?? paneCwd.get(paneId)?.cwd ?? fallbackCwd,
    shellOverride: resolveWindowsShellOverride(
      sessionMetadata?.shellOverride ?? tabShellOverride,
      state.settings?.terminalWindowsShell
    ),
    executionHostId
  })
}

/** A running agent, not a shell prompt, reads what this pane is sent. */
export function isTerminalPaneInputReadByAgent(
  state: Pick<TerminalTabShellState, 'paneForegroundAgentByPaneKey' | 'agentStatusByPaneKey'>,
  paneKey: string
): boolean {
  const foreground = state.paneForegroundAgentByPaneKey?.[paneKey]
  if (foreground?.agent && !foreground.shellForeground) {
    return true
  }
  const hookRow = state.agentStatusByPaneKey?.get(paneKey)
  return hookRow !== undefined && hookRow.state !== 'done'
}

export function isTerminalPaneWindowsCmdPrompt(
  args: TerminalPaneConptyArgs & {
    paneKey: string
    isAlternateBuffer: boolean
    isWindowsTerminalHost?: boolean
  }
): boolean {
  if (args.isAlternateBuffer || isTerminalPaneInputReadByAgent(args.state, args.paneKey)) {
    return false
  }
  const tabShellOverride = args.state.tabsByWorktree[args.worktreeId]?.find(
    (candidate) => candidate.id === args.tabId
  )?.shellOverride
  if (isTerminalPaneLocalWindowsConpty(args)) {
    const sessionMetadata = args.transport?.getLocalSessionMetadata?.()
    const resolvedShell = resolveWindowsShellOverride(
      sessionMetadata?.shellOverride ?? tabShellOverride,
      args.state.settings?.terminalWindowsShell
    )
    return resolveWindowsShellStartupFamily(resolvedShell) === 'cmd'
  }
  if (!args.isWindowsTerminalHost) {
    return false
  }
  // Remote Windows hosts cannot use the local client's terminalWindowsShell setting.
  return resolveWindowsShellStartupFamily(tabShellOverride) === 'cmd'
}
