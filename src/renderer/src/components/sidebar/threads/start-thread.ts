import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toast } from 'sonner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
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
  const superseded = () => cancelled() || stale()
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
  const launchState = () => ({
    ...useAppStore.getState(),
    activeWorktreeId: destinationId,
    activeWorkspaceExecutionHostId: host.id
  })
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
  const state = useAppStore.getState()
  if (
    superseded() ||
    state.activeWorktreeId !== activeWorktreeId ||
    state.activeWorkspaceExecutionHostId !== initial.activeWorkspaceExecutionHostId ||
    selectFrontTab(state)?.id !== selectFrontTab(initial)?.id ||
    state.activeTabId !== initial.activeTabId ||
    state.activeView !== initial.activeView
  ) {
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
  const current = state.getKnownWorktreeById(worktreeId, host.id)
  if (
    !current ||
    current.isArchived ||
    current.isBare ||
    current.botOwner ||
    current.orchestrationProvenance ||
    current.path !== selected.path ||
    target !== getDetectionTargetIdentityForWorktree(launchState(), worktreeId) ||
    getResolvedExecutionHostIdForWorktree(launchState(), worktreeId) !== host.id
  ) {
    throw new Error(translate('threads.moved', 'Workspace host changed. Try again.'))
  }
  const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, {
    executionHostId: host.id,
    providesInitialSurface: true,
    revealInSidebar: false,
    clearSidebarFilters: false
  })
  if (!reportAgentWorkspaceActivation(outcome, agent)) {
    return
  }
  launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    agent,
    worktreeId,
    workspaceExecutionHostId: host.id,
    autoFocus: true
  })
}
