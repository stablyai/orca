import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { resolveRuntimeHostTerminalWindowsShell } from '@/lib/agent-session/resume/agent-resume-launch-target'
import { getAiVaultResumeWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveLocalWindowsTerminalShellOverrideForTab } from '#shared/shell/launch/local-windows-terminal-runtime'
import { resolveHostAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'

export type QuickCommandHostTarget = {
  hostPlatform: NodeJS.Platform | undefined
  /** Shell family when the executing host is Windows; undefined leaves unknown Windows shells untouched. */
  shellFamily: AgentStartupShell | undefined
  /** `shellFamily` is only the remote host's default; the project may start another shell. */
  isReportedDefaultShell?: true
}

export type QuickCommandHostTargetOptions = {
  /** The tab of an existing pane; absent for a new terminal. */
  tabId?: string
  liveShellOverride?: string | null
}

export type QuickCommandHostTargetState = Parameters<
  typeof resolveWorktreeExecutionHostPlatform
>[0] &
  Parameters<typeof getLocalProjectExecutionRuntimeContext>[0] & {
    settings?: { terminalWindowsShell?: string | null } | null
    tabsByWorktree: Record<
      string,
      readonly { id: string; shellOverride?: string | null }[] | undefined
    >
  }

/** The Windows shell this machine would start for the tab, or for a new terminal, now. */
function resolveLocalSpawnShell(
  args: { state: QuickCommandHostTargetState; worktreeId: string; tabId?: string },
  clientPlatform: NodeJS.Platform
): string | undefined {
  const tabShellOverride = args.tabId
    ? args.state.tabsByWorktree[args.worktreeId]?.find((candidate) => candidate.id === args.tabId)
        ?.shellOverride
    : undefined
  const workspacePath = getAiVaultResumeWorkspacePath(args.state, args.worktreeId)
  return resolveLocalWindowsTerminalShellOverrideForTab({
    explicitShellOverride: tabShellOverride?.trim() || undefined,
    defaultWindowsShell: args.state.settings?.terminalWindowsShell ?? undefined,
    isWslWorktree: Boolean(workspacePath && parseWslUncPath(workspacePath)),
    projectRuntime: getLocalProjectExecutionRuntimeContext(
      args.state,
      args.worktreeId,
      clientPlatform
    )
  })
}

/** Pure resolver for the executing host OS and Windows shell family of a quick-command target. */
export function resolveQuickCommandHostTarget(args: {
  state: QuickCommandHostTargetState
  statuses: RuntimeStatuses
  worktreeId: string
  clientPlatform?: NodeJS.Platform
  gitBashAvailable?: boolean
  tabId?: string
  liveShellOverride?: string | null
}): QuickCommandHostTarget {
  const clientPlatform = args.clientPlatform ?? CLIENT_PLATFORM
  const fact = resolveWorktreeExecutionHostPlatform(
    args.state,
    args.statuses,
    args.worktreeId,
    null
  )
  if (fact.kind !== 'known') {
    return { hostPlatform: undefined, shellFamily: undefined }
  }
  const hostPlatform = fact.hostKind === 'local' ? clientPlatform : fact.platform
  if (hostPlatform !== 'win32') {
    return { hostPlatform, shellFamily: undefined }
  }

  if (fact.hostKind === 'local') {
    return {
      hostPlatform,
      shellFamily: resolveHostAgentStartupShell({
        platform: hostPlatform,
        isRemote: false,
        // A running shell outlives a change of the project's runtime.
        tabShellOverride:
          args.liveShellOverride?.trim() || resolveLocalSpawnShell(args, clientPlatform),
        hostTerminalWindowsShell: args.state.settings?.terminalWindowsShell,
        gitBashAvailable: args.gitBashAvailable ?? readLocalGitBashAvailability()
      })
    }
  }

  // A remote host reports only its default shell, and an existing pane may run another one.
  if (args.tabId) {
    return { hostPlatform, shellFamily: undefined }
  }
  const connectionId = getConnectionIdFromState(args.state, args.worktreeId)
  return {
    hostPlatform,
    shellFamily: resolveHostAgentStartupShell({
      platform: hostPlatform,
      isRemote: true,
      hostTerminalWindowsShell: connectionId
        ? null
        : resolveRuntimeHostTerminalWindowsShell(
            args.statuses,
            getExecutionHostIdForWorktree(args.state, args.worktreeId)
          )
    }),
    isReportedDefaultShell: true
  }
}

/** The OS and Windows shell family of the machine that runs the workspace's terminals. */
export function quickCommandHostTarget(
  worktreeId: string,
  options?: QuickCommandHostTargetOptions
): QuickCommandHostTarget {
  return resolveQuickCommandHostTarget({
    state: useAppStore.getState(),
    statuses: readRuntimeStatuses(),
    worktreeId,
    ...options
  })
}
