import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isRelayedWslMachineUnverified,
  relayedWslHostOf
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  type ComposerHostPairing,
  readComposerHostPairing
} from '@/lib/workspace/creation/composer-host-pairing'
import { toast } from 'sonner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { reseedGatedEmptyWorkspace } from '@/lib/workspace/activation/initial-surface/worktree-initial-terminal-seeding'
import { useAppStore } from '@/store'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { agentLaunchPromptArrived } from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import {
  findWorkspaceWithoutOpening,
  startAgentLaunchInBackground
} from '@/lib/agent-session/launch/new-tab/background-agent-launch'
import { agentTabLaunchStore } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { resolveDefaultAgentForWorktreeNewTab } from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  reportAgentWorkspaceActivation,
  type WorkspaceActivationOutcome,
  workspaceNavigationRequested
} from '@/lib/workspace/activation/worktree-activation-outcome'
import { opensInThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  type ExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  THREAD_HOME_GROUP_PREFIX,
  THREAD_HOME_REQUEST
} from '#shared/folder-workspaces/thread-home'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { holdEmptyWorkspaceDefaultSurfaceForLaunch } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { buildComposerHosts } from '@/lib/workspace/creation/new-workspace-composer-hosts'
import { resolveNoProjectHostId } from '@/lib/workspace/creation/no-project-host-options'
import { projectlessThreadHostId } from './projectless-thread-host'

export type ThreadDestination = { id: string; hostId: ExecutionHostId } | null

export function createThreadOwnerChangeCheck(hostId: ExecutionHostId) {
  const host = parseRoutableExecutionHostId(hostId)
  const profile = useAppStore.getState().activeOrcaProfileId
  const registration = () =>
    host?.kind === 'runtime'
      ? getRuntimeEnvironmentRegistration(pairingEnvironmentId(host.environmentId))
      : undefined
  const owner = registration()
  const relay = relayedWslHostOf(hostId)
  return () =>
    !host ||
    owner !== registration() ||
    (relay !== null && isRelayedWslMachineUnverified(relay.pairedEnvironmentId)) ||
    (relay?.installationId !== undefined &&
      relayedWslHostOf(hostId)?.installationId !== relay.installationId) ||
    useAppStore.getState().activeOrcaProfileId !== profile
}

type ThreadLaunchOptions = {
  /** Null opens a plain terminal; absent uses the workspace's default agent. */
  agent?: string | null
  /** What a plain terminal runs first. */
  terminalCommand?: string
  /** With a null agent: opened in place of the terminal. */
  quickTab?: 'terminal' | 'browser' | 'file'
  /** Where a thread without a project starts; absent follows the workspace in front. */
  projectlessHostId?: ExecutionHostId
  projectlessPairing?: ComposerHostPairing
  /** A folder the user already has, instead of one of its own; `~` is the host's home folder. */
  projectlessFolder?: { folderPath: string; name: string }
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
  /** Runs before the thread takes the view, or once it started in the background. */
  onOpening?: () => void
  /** Told after that whether the agent, chat or terminal has what it was sent; it never rejects. */
  onStarted?: (arrived: boolean | Promise<boolean>) => void
  /** Starts it behind what the user looks at; a plain terminal has no task to start with. */
  inBackground?: true
}

const workspaceUnavailable = () =>
  new Error(
    translate('threads.unavailable', 'That workspace is unavailable. Choose another workspace.')
  )

const reportOpenElsewhere = (): void => {
  toast.error(
    translate(
      'threads.openElsewhere',
      'That workspace is open in another window. Start the thread there.'
    )
  )
}

/** Whether the thread opened; false when the user moved on or was already told why. */
// oxlint-disable-next-line max-lines-per-function, complexity -- the launch steps run in one order and share its rollback.
export async function startThread(
  destination: ThreadDestination,
  cancelled: () => boolean,
  options: ThreadLaunchOptions = {}
): Promise<boolean> {
  const initial = useAppStore.getState()
  const { settings, activeWorktreeId } = initial
  const { inBackground } = options
  if (!settings) {
    throw new Error(translate('threads.loading', 'Wait for settings to load and try again.'))
  }
  const hostId =
    destination?.hostId ??
    options.projectlessHostId ??
    resolveNoProjectHostId(
      buildComposerHosts(initial, readRuntimeStatuses()),
      null,
      projectlessThreadHostId(initial),
      {
        startsThread: true,
        isWebClient: false
      }
    )
  const host = parseRoutableExecutionHostId(hostId)
  if (!host || (!destination && host.kind === 'ssh')) {
    throw new Error(
      translate(
        'threads.host',
        'Threads without a project are unavailable on this host. Start in an open workspace instead.'
      )
    )
  }
  // A background retry may start after the machine chosen on the page has been replaced.
  const pairing = readComposerHostPairing(
    host.id,
    destination ? undefined : options.projectlessPairing
  )
  if (!pairing.matches) {
    throw new Error(
      pairing.pending
        ? translate('threads.hostPending', 'Wait for Orca to verify this host, then try again.')
        : translate(
            'startPage.hostChanged',
            'This host changed. Choose a host again before sending.'
          )
    )
  }
  const stale = createThreadOwnerChangeCheck(host.id)
  const superseded = () => {
    const state = useAppStore.getState()
    return (
      cancelled() ||
      stale() ||
      (!inBackground &&
        (state.activeWorktreeId !== activeWorktreeId ||
          state.activeWorkspaceExecutionHostId !== initial.activeWorkspaceExecutionHostId ||
          selectFrontTab(state)?.id !== selectFrontTab(initial)?.id ||
          state.activeTabId !== initial.activeTabId ||
          state.activeView !== initial.activeView))
    )
  }
  let worktreeId: string
  let allocated: FolderWorkspace | undefined
  if (destination) {
    worktreeId = destination.id
  } else {
    const created = await appStoreActions.createFolderWorkspace(
      {
        projectGroupId: THREAD_HOME_REQUEST,
        agentLaunchMode: 'structured',
        ...options.projectlessFolder
      },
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
      (!options.projectlessFolder && folderPath.split(/[\\/]/).pop() !== id)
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
  let used = false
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
    // Another window draws that workspace's tabs, so nothing can start there from here.
    if (inBackground && !opensInThisWindow(worktreeId, host.id)) {
      reportOpenElsewhere()
      return false
    }
    // The picker brings no task, so raising the other window is all the answer it needs.
    const ownedElsewhere = (outcome: WorkspaceActivationOutcome): boolean =>
      options.launch !== undefined &&
      'refused' in outcome &&
      outcome.refused.reason === 'owned-by-other-window'
    if (options.agent === null) {
      if (superseded() || inBackground) {
        return false
      }
      const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, activation)
      used = workspaceNavigationRequested(outcome)
      if (!('opened' in outcome)) {
        if (!outcome.refused.failureNotified) {
          throw workspaceUnavailable()
        }
        if (ownedElsewhere(outcome)) {
          reportOpenElsewhere()
        }
        return false
      }
      options.onOpening?.()
      if (options.quickTab && options.quickTab !== 'terminal') {
        return await openProjectlessTab(worktreeId, options.quickTab, () => {
          const state = useAppStore.getState()
          return (
            !stale() &&
            state.activeWorktreeId === worktreeId &&
            state.activeView === 'terminal' &&
            opensInThisWindow(worktreeId, host.id) &&
            getResolvedExecutionHostIdForWorktree(state, worktreeId) === host.id
          )
        })
      }
      const { activeGroupIdByWorktree } = useAppStore.getState()
      let opened = false
      // A slow host's workspace looks empty until it answers, and would be given a second terminal.
      const release = holdEmptyWorkspaceDefaultSurfaceForLaunch(worktreeId)
      await openNewTerminalTabInWorkspace(
        useAppStore.getState,
        worktreeId,
        activeGroupIdByWorktree[worktreeId],
        {
          command: options.terminalCommand,
          onOpened: () => {
            opened = true
          }
        }
      ).finally(release)
      options.onStarted?.(opened)
      return opened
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
      ...(inBackground ? { activate: false, opensChatBehind: true as const } : {}),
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
        const outcome = inBackground
          ? findWorkspaceWithoutOpening(worktreeId, host.id)
          : activateAndRevealWorkspaceWithOutcome(worktreeId, activation)
        used = !inBackground && workspaceNavigationRequested(outcome)
        opening = reportAgentWorkspaceActivation(outcome, isTuiAgent(agent) ? agent : undefined)
        if (ownedElsewhere(outcome)) {
          reportOpenElsewhere()
        }
        if (opening && !inBackground) {
          options.onOpening?.()
        }
        return opening
      }
    })
    if (inBackground) {
      const started = await startAgentLaunchInBackground(result, worktreeId)
      // A server that never answered may have started it, so its folder stays.
      used =
        started ||
        (opening &&
          host.kind === 'runtime' &&
          result !== null &&
          !('refused' in result) &&
          !result.structuredSettlement)
      if (started) {
        options.onOpening?.()
      }
      options.onStarted?.(started && agentLaunchPromptArrived(result))
      return started
    }
    // A deferred launch invokes beforeSurfaceOpen only after the host answers.
    if (!used && result && !('refused' in result)) {
      await result.structuredSettlement
    }
    if (opening) {
      options.onStarted?.(agentLaunchPromptArrived(result))
    }
  } finally {
    if (allocated && !used && !stale()) {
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
  await appStoreActions.deleteFolderWorkspace(allocated.id, {
    executionHostId: hostId,
    automatic: true
  })
}

async function openProjectlessTab(
  worktreeId: string,
  tab: 'browser' | 'file',
  stillHere: () => boolean
): Promise<boolean> {
  if (!stillHere()) {
    return false
  }
  // Closing the start page ends its navigation watch. Track subsequent navigation from here.
  let left = false
  const previous = selectFrontTab(useAppStore.getState())?.id
  const selected = new Set<string>()
  const trackSelection = () => {
    const front = selectFrontTab(useAppStore.getState())
    if (front && front.id !== previous) {
      selected.add(front.entityId)
    }
  }
  const stop = subscribeAppStoreKeys(
    [
      'activeWorktreeId',
      'activeView',
      'activeWorkspaceExecutionHostId',
      'activeOrcaProfileId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    () => {
      left ||= !stillHere()
      if (tab === 'browser') {
        trackSelection()
      }
    }
  )
  const isCurrentRequest = () => !left && stillHere()
  const release = holdEmptyWorkspaceDefaultSurfaceForLaunch(worktreeId)
  let opened = false
  try {
    const state = useAppStore.getState()
    const groupId =
      state.activeGroupIdByWorktree[worktreeId] ?? state.ensureWorktreeRootGroup(worktreeId)
    if (tab === 'file') {
      opened = await state.openNewMarkdownInActiveWorkspace(groupId, { isCurrentRequest })
    } else {
      await state.openNewBrowserTabInActiveWorkspace(groupId, undefined, {
        isCurrentRequest,
        canActivateBrowser: (browserTabId) => {
          trackSelection()
          return (
            isCurrentRequest() &&
            (selected.size === 0 || (selected.size === 1 && selected.has(browserTabId)))
          )
        },
        selectWorktree: false
      })
      opened = isCurrentRequest()
    }
    return opened
  } finally {
    stop()
    release()
    if (!opened && isCurrentRequest()) {
      reseedGatedEmptyWorkspace(worktreeId, {
        callerProvidesSurface: false,
        seedUserDefaultSurface: true
      })
    }
  }
}
