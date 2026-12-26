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
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveLocalWindowsTerminalShellOverrideForTab } from '#shared/shell/launch/local-windows-terminal-runtime'
import { resolveHostAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'

export type QuickCommandHostTarget = {
  hostPlatform: NodeJS.Platform | undefined
  /** Shell family when the executing host is Windows; undefined leaves unknown Windows shells untouched. */
  shellFamily: AgentStartupShell | undefined
}

export type QuickCommandHostTargetOptions = {
  tabId?: string
  liveShellOverride?: string | null
  honoursRemoteTabShellOverride?: boolean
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

/** Pure resolver for the executing host OS and Windows shell family of a quick-command target. */
export function resolveQuickCommandHostTarget(args: {
  state: QuickCommandHostTargetState
  statuses: RuntimeStatuses
  worktreeId: string
  clientPlatform?: NodeJS.Platform
  gitBashAvailable?: boolean
  tabId?: string
  liveShellOverride?: string | null
  honoursRemoteTabShellOverride?: boolean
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

  const executionHostId = getExecutionHostIdForWorktree(args.state, args.worktreeId)
  const tabShellOverride = args.tabId
    ? args.state.tabsByWorktree[args.worktreeId]?.find((candidate) => candidate.id === args.tabId)
        ?.shellOverride
    : undefined

  if (fact.hostKind === 'local') {
    const explicitShellOverride =
      args.liveShellOverride?.trim() || tabShellOverride?.trim() || undefined
    const workspacePath = getAiVaultResumeWorkspacePath(args.state, args.worktreeId)
    const projectRuntime = getLocalProjectExecutionRuntimeContext(
      args.state,
      args.worktreeId,
      clientPlatform
    )
    const effectiveShell = resolveLocalWindowsTerminalShellOverrideForTab({
      explicitShellOverride,
      defaultWindowsShell: args.state.settings?.terminalWindowsShell ?? undefined,
      isWslWorktree: Boolean(workspacePath && parseWslUncPath(workspacePath)),
      projectRuntime
    })
    return {
      hostPlatform,
      shellFamily: resolveHostAgentStartupShell({
        platform: hostPlatform,
        isRemote: false,
        tabShellOverride: effectiveShell,
        hostTerminalWindowsShell: args.state.settings?.terminalWindowsShell,
        gitBashAvailable: args.gitBashAvailable ?? readLocalGitBashAvailability()
      })
    }
  }

  const connectionId = getConnectionIdFromState(args.state, args.worktreeId)
  const spawnsInServerShell =
    !args.honoursRemoteTabShellOverride && parseExecutionHostId(executionHostId)?.kind === 'runtime'
  return {
    hostPlatform,
    shellFamily: resolveHostAgentStartupShell({
      platform: hostPlatform,
      isRemote: true,
      tabShellOverride:
        fact.hostKind === 'ssh' || spawnsInServerShell ? null : (tabShellOverride ?? null),
      hostTerminalWindowsShell: connectionId
        ? null
        : resolveRuntimeHostTerminalWindowsShell(args.statuses, executionHostId)
    })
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
