import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { authorityKey } from '#shared/execution-host/host-authority'
import { agentLaunchIgnoresFolderRuntime } from '#shared/agent-launch/startup/agent-launch-runtime'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { sameWslDistroName } from '#shared/file-access/windows-path-access'
import { resolveLocalPaneShellTarget } from '@/lib/agent-session/accounts/local-pane-shell-target'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { runtimeHostPlatformFact } from '@/runtime/hosts/platform/runtime-host-platform-fact'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import type { AppState } from '@/store/types'

/** Terminal content still belongs to its placement workspace; a cwd cannot move execution to another host. */
export function canLaunchSourceControlSectionAgentInPlace(
  state: WorktreeOperationRouteState,
  worktreeId: string,
  placementWorkspaceId: string
): boolean {
  const content = resolveOwner(state, { workspaceId: worktreeId })
  const placement = resolveOwner(state, { workspaceId: placementWorkspaceId })
  return (
    content.kind === 'resolved' &&
    placement.kind === 'resolved' &&
    authorityKey(content.owner) === authorityKey(placement.owner)
  )
}

/** One Windows host runs native and WSL terminals; false when either side's is unknown. */
export function placementSharesTerminalEnvironment(
  state: AppState,
  worktreeId: string,
  placementWorkspaceId: string,
  agent: TuiAgent
): boolean {
  const content = resolveOwner(state, { workspaceId: worktreeId })
  if (content.kind !== 'resolved') {
    return false
  }
  const { endpoint, at } = content.owner
  if (at !== LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  if (endpoint.kind === 'environment') {
    // A paired project's Windows or WSL choice may be missing or belong to this computer.
    const host = runtimeHostPlatformFact(readRuntimeStatuses(), endpoint.environmentId, null)
    return host.kind === 'known' && host.platform !== 'win32'
  }
  const own = resolveLocalPaneShellTarget({
    cwd: selectKnownWorktreeById(state, worktreeId)?.path ?? null,
    shellOverride: undefined,
    settings: state.settings,
    resolveProjectRuntime: () => getLocalProjectExecutionRuntimeContext(state, worktreeId)
  })
  const placement = resolveLocalPaneShellTarget({
    // The agent starts in the repository, so the placement's own path doesn't decide.
    cwd: null,
    shellOverride: undefined,
    settings: state.settings,
    resolveProjectRuntime: () => {
      const runtime = getLocalProjectExecutionRuntimeContext(state, placementWorkspaceId)
      return parseWorkspaceKey(placementWorkspaceId)?.type === 'folder' &&
        agentLaunchIgnoresFolderRuntime(runtime, agent)
        ? undefined
        : runtime
    }
  })
  if (own.runtime === 'host' || placement.runtime === 'host') {
    return own.runtime === placement.runtime
  }
  return Boolean(
    own.wslDistro && placement.wslDistro && sameWslDistroName(own.wslDistro, placement.wslDistro)
  )
}

export function showSourceControlAgentStartedIn(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): void {
  const worktree = useAppStore.getState().getKnownWorktreeById(worktreeId, executionHostId)
  const name = worktree
    ? resolveWorktreeDisplayName(worktree)
    : translate('auto.components.sidebar.WorktreeContextMenu.workspaceSection', 'Workspace')
  toast.success(
    translate('sourceControl.sectionAgentStarted', 'Started in {{value0}}', { value0: name }),
    {
      action: workspaceNavigationToastAction({ workspaceId: worktreeId, executionHostId })
    }
  )
}
