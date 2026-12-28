import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toast } from 'sonner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '@/store'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { agentTabLaunchStore } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { resolveDefaultAgentForWorktreeNewTab } from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  reportAgentWorkspaceActivation,
  workspaceNavigationRequested
} from '@/lib/workspace/activation/worktree-activation-outcome'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  type ExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  THREAD_HOME_GROUP_PREFIX,
  THREAD_HOME_REQUEST
} from '../../../../../shared/folder-workspaces/thread-home'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { projectlessThreadHostId } from './projectless-thread-host'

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

type ThreadLaunchOptions = {
  /** Null opens a plain terminal; absent uses the workspace's default agent. */
  agent?: TuiAgent | null
  /** What a plain terminal runs first. */
  terminalCommand?: string
  launch?: Pick<
    LaunchAgentInNewTabArgs,
    | 'prompt'
    | 'promptAttachments'
    | 'promptDelivery'
    | 'requestedSurface'
    | 'selectedExecutionHostId'
    | 'agentArgs'
    | 'sessionOptions'
    | 'chatSessionOptions'
    | 'launchSource'
  >
  onOpening?: () => void
}

const workspaceUnavailable = () =>
  new Error(
    translate('threads.unavailable', 'That workspace is unavailable. Choose another workspace.')
  )

/** Whether the thread opened; false when the user moved on or was already told why. */
export async function startThread(
  destination: ThreadDestination,
  cancelled: () => boolean,
  options: ThreadLaunchOptions = {}
): Promise<boolean> {
  const initial = useAppStore.getState()
  const { settings, activeWorktreeId } = initial
  if (!settings) {
    throw new Error(translate('threads.loading', 'Wait for settings to load and try again.'))
  }
  const hostId = destination?.hostId ?? projectlessThreadHostId(initial)
  const host = parseRoutableExecutionHostId(hostId)
  if (!host || (!destination && host.kind === 'ssh')) {
    throw new Error(
      translate(
        'threads.host',
        'Threads without a project are unavailable on this host. Start in an open workspace instead.'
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
  let worktreeId: string
  let allocated: FolderWorkspace | undefined
  if (destination) {
    worktreeId = destination.id
  } else {
    const created = await appStoreActions.createFolderWorkspace(
      { projectGroupId: THREAD_HOME_REQUEST, agentLaunchMode: 'structured' },
      { runtimeEnvironmentId: host.kind === 'runtime' ? host.environmentId : null }
    )
    if (!created) {
      if (superseded()) {
        return false
      }
      throw new Error(translate('threads.homeError', 'Could not start a thread without a project.'))
    }
    const { id, folderPath } = created.folderWorkspace
    // Never launch in or delete an older host's shared Home.
    if (
      !created.folderWorkspace.projectGroupId.startsWith(THREAD_HOME_GROUP_PREFIX) ||
      folderPath.split(/[\\/]/).pop() !== id
    ) {
      throw new Error(
        translate(
          'threads.host',
          'Threads without a project are unavailable on this host. Start in an open workspace instead.'
        )
      )
    }
    allocated = created.folderWorkspace
    worktreeId = folderWorkspaceKey(id)
  }
  let opening = false
  let navigationRequested = false
  try {
    if (superseded() || !worktreeId) {
      return false
    }
    // Resolve inventory for the selected copy before changing the user's actual selection.
    const scope = { worktreeId, workspaceExecutionHostId: host.id }
    const launchState = () => agentTabLaunchStore(useAppStore.getState(), scope)
    const availableWorkspace = (state: ReturnType<typeof launchState>) => {
      const workspace = state.getKnownWorktreeById(worktreeId, host.id)
      if (
        !workspace ||
        workspace.isArchived ||
        workspace.isBare ||
        workspace.botOwner ||
        workspace.orchestrationProvenance ||
        getResolvedExecutionHostIdForWorktree(state, worktreeId) !== host.id
      ) {
        return null
      }
      return workspace
    }
    const initialLaunchState = launchState()
    const selected = availableWorkspace(initialLaunchState)
    if (!selected) {
      throw new Error(
        translate('threads.unavailable', 'That workspace is unavailable. Choose another workspace.')
      )
    }
    const activation = {
      executionHostId: host.id,
      providesInitialSurface: true,
      revealInSidebar: false,
      clearSidebarFilters: false
    }
    if (options.agent === null) {
      if (superseded()) {
        return false
      }
      const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, activation)
      navigationRequested = workspaceNavigationRequested(outcome)
      if (!('opened' in outcome)) {
        if (!outcome.refused.failureNotified) {
          throw workspaceUnavailable()
        }
        return false
      }
      options.onOpening?.()
      const { activeGroupIdByWorktree } = useAppStore.getState()
      await openNewTerminalTabInWorkspace(
        useAppStore.getState,
        worktreeId,
        activeGroupIdByWorktree[worktreeId],
        { command: options.terminalCommand }
      )
      return true
    }
    const target = getDetectionTargetIdentityForWorktree(initialLaunchState, worktreeId)
    const agent =
      options.agent ?? (await resolveDefaultAgentForWorktreeNewTab(launchState, worktreeId))
    if (superseded()) {
      return false
    }
    if (!agent) {
      toast.error(
        translate(
          'threads.noAgent',
          'Choose an available default agent in Settings to start a thread.'
        )
      )
      return false
    }
    const result = launchAgentInNewTabWithOutcome({
      ...options.launch,
      requestId: createNonSecureContextUuid(),
      agent,
      worktreeId,
      workspaceExecutionHostId: host.id,
      // The launcher may still be waiting for the host to choose chat or terminal.
      beforeSurfaceOpen: () => {
        if (superseded()) {
          return false
        }
        const state = launchState()
        if (
          availableWorkspace(state)?.path !== selected.path ||
          target !== getDetectionTargetIdentityForWorktree(state, worktreeId)
        ) {
          toast.error(translate('threads.moved', 'Workspace host changed. Try again.'))
          return false
        }
        const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, activation)
        navigationRequested = workspaceNavigationRequested(outcome)
        opening = reportAgentWorkspaceActivation(outcome, agent)
        if (opening) {
          options.onOpening?.()
        }
        return opening
      }
    })
    // A deferred launch invokes beforeSurfaceOpen only after the host answers.
    if (!navigationRequested && result && !('refused' in result)) {
      await result.structuredSettlement
    }
  } finally {
    if (allocated && !navigationRequested && !stale()) {
      await discardUnusedThread(allocated, host.id)
    }
  }
  return opening
}

async function discardUnusedThread(allocated: FolderWorkspace, hostId: ExecutionHostId) {
  const state = useAppStore.getState()
  const key = folderWorkspaceKey(allocated.id)
  const current = findFolderWorkspaceOwner(state, allocated.id, hostId)
  // The allocation is published while agent detection is still pending.
  if (
    current?.folderPath !== allocated.folderPath ||
    current.projectGroupId !== allocated.projectGroupId ||
    state.activeWorktreeId === key ||
    state.everActivatedWorktreeIds.has(key) ||
    state.unifiedTabsByWorktree[key]?.length ||
    state.tabsByWorktree[key]?.length ||
    getWorkspaceMarkerWindowKey(key, hostId)
  ) {
    return
  }
  await appStoreActions.deleteFolderWorkspace(allocated.id, { executionHostId: hostId })
}
