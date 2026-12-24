import { beginNewThread } from '@/lib/agent-session/unsent-thread'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toast } from 'sonner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { agentTabLaunchStore } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { resolveDefaultAgentForWorktreeNewTab } from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import { THREAD_HOME_REQUEST } from '../../../../../shared/folder-workspaces/thread-home'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type ThreadDestination = { id: string; hostId: ExecutionHostId } | null

export function createThreadOwnerChangeCheck(hostId: ExecutionHostId) {
  const host = parseRoutableExecutionHostId(hostId)
  const profile = useAppStore.getState().activeOrcaProfileId
  const registration = () =>
    host?.kind === 'runtime' ? getRuntimeEnvironmentRegistration(host.environmentId) : undefined
  const owner = registration()
  return () =>
    !host || owner !== registration() || useAppStore.getState().activeOrcaProfileId !== profile
}

export async function startThread(destination: ThreadDestination, cancelled: () => boolean) {
  const initial = useAppStore.getState()
  const { settings, activeWorktreeId } = initial
  if (!settings) {
    throw new Error(translate('threads.loading', 'Wait for settings to load and try again.'))
  }
  const hostId =
    destination?.hostId ??
    normalizeDefaultWorktreeHostId(settings.defaultWorktreeHostId) ??
    initial.activeWorkspaceExecutionHostId ??
    getResolvedExecutionHostIdForWorktree(initial, activeWorktreeId) ??
    LOCAL_EXECUTION_HOST_ID
  const host = parseRoutableExecutionHostId(hostId)
  if (!host || (!destination && host.kind === 'ssh')) {
    throw new Error(
      translate(
        'threads.host',
        'Home is unavailable on this host. Start in an open workspace instead.'
      )
    )
  }
  const stale = createThreadOwnerChangeCheck(host.id)
  const superseded = () => {
    const state = useAppStore.getState()
    return (
      cancelled() ||
      stale() ||
      state.activeWorktreeId !== activeWorktreeId ||
      state.activeWorkspaceExecutionHostId !== initial.activeWorkspaceExecutionHostId ||
      selectFrontTab(state)?.id !== selectFrontTab(initial)?.id ||
      state.activeTabId !== initial.activeTabId ||
      state.activeView !== initial.activeView
    )
  }
  let worktreeId = destination?.id
  if (!destination) {
    const home = await appStoreActions.createFolderWorkspace(
      { projectGroupId: THREAD_HOME_REQUEST, agentLaunchMode: 'structured' },
      { runtimeEnvironmentId: host.kind === 'runtime' ? host.environmentId : null }
    )
    if (superseded()) {
      return
    }
    if (!home) {
      throw new Error(translate('threads.homeError', 'Could not open Home.'))
    }
    worktreeId = folderWorkspaceKey(home.folderWorkspace.id)
  }
  if (cancelled() || !worktreeId) {
    return
  }
  // Resolve inventory for the selected copy before changing the user's actual selection.
  const destinationId = worktreeId
  const scope = { worktreeId: destinationId, workspaceExecutionHostId: host.id }
  const launchState = () => agentTabLaunchStore(useAppStore.getState(), scope)
  const selected = useAppStore.getState().getKnownWorktreeById(worktreeId, host.id)
  if (
    !selected ||
    selected.isArchived ||
    selected.isBare ||
    selected.botOwner ||
    selected.orchestrationProvenance ||
    getResolvedExecutionHostIdForWorktree(launchState(), worktreeId) !== host.id
  ) {
    throw new Error(
      translate('threads.unavailable', 'That workspace is unavailable. Choose another workspace.')
    )
  }
  const target = getDetectionTargetIdentityForWorktree(launchState(), worktreeId)
  const agent = await resolveDefaultAgentForWorktreeNewTab(launchState, worktreeId)
  if (superseded()) {
    return
  }
  if (!agent) {
    toast.error(
      translate(
        'threads.noAgent',
        'Choose an available default agent in Settings to start a thread.'
      )
    )
    return
  }
  let opening = false
  const requestId = createNonSecureContextUuid()
  if (host.id === LOCAL_EXECUTION_HOST_ID) {
    await beginNewThread(requestId, destinationId)
    if (superseded()) {
      return
    }
  }
  const result = launchAgentInNewTabWithOutcome({
    requestId,
    agent,
    worktreeId: destinationId,
    workspaceExecutionHostId: host.id,
    // The launcher may still be waiting for the host to choose chat or terminal.
    beforeSurfaceOpen: () => {
      if (superseded()) {
        return false
      }
      const state = launchState()
      const current = state.getKnownWorktreeById(destinationId, host.id)
      if (
        !current ||
        current.isArchived ||
        current.isBare ||
        current.botOwner ||
        current.orchestrationProvenance ||
        current.path !== selected.path ||
        target !== getDetectionTargetIdentityForWorktree(state, destinationId) ||
        getResolvedExecutionHostIdForWorktree(state, destinationId) !== host.id
      ) {
        toast.error(translate('threads.moved', 'Workspace host changed. Try again.'))
        return false
      }
      const outcome = activateAndRevealWorkspaceWithOutcome(destinationId, {
        executionHostId: host.id,
        providesInitialSurface: true,
        revealInSidebar: false,
        clearSidebarFilters: false
      })
      opening = reportAgentWorkspaceActivation(outcome, agent)
      return opening
    }
  })
  if (!opening && result && 'structuredSettlement' in result) {
    await result.structuredSettlement
  }
}
