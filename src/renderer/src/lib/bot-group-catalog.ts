import type { BotGroup } from '../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { botGroupRoomLabel } from './bot-group-room-label'
import { refreshBotHostGroups } from './bot-group-list'
import { botTarget, callBotRpc } from './bot-hosts'
import { callBotGroupRpc } from './bot-group-rpc'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import {
  isTabOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from './workspace/ownership/window-ownership-client'
import type { AppState } from '../store/types'
import { selectFrontTab } from '../store/slices/tabs/active-tab-selection'

/** The tab of one room in the group: the original room's, or a thread's. */
function roomTab(state: AppState, group: Pick<BotGroup, 'folderWorkspaceId'>, roomId: string) {
  return state.unifiedTabsByWorktree[folderWorkspaceKey(group.folderWorkspaceId)]?.find(
    (tab) => tab.contentType === 'room' && tab.entityId === roomId
  )
}

function showRoomTab(workspace: string, tabId: string, executionHostId?: ExecutionHostId): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(workspace, groupId)
  } else if (
    !isTabOwnedByThisWindow(workspace, tabId, executionHostId) &&
    selectInOwnerWindow(workspaceRefForRenderer(workspace, executionHostId), tabId)
  ) {
    return
  }
  state.activateTab(tabId, { worktreeId: workspace })
  state.setActiveTabType('agent-session', workspace)
}

/** A group switch keeps its active thread. A Chats menu pick names the room, including the original. */
export async function openBotGroup(group: BotGroup, roomId?: string): Promise<boolean> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const label = botGroupRoomLabel(group, roomId === group.id ? undefined : roomId)
  return openBotGroupRoom(group, roomId, label, () => !intent.moved(), undefined, 'shown').finally(
    intent.stop
  )
}

/** A new thread in the group, opened in its own room tab beside the others. */
export async function startBotGroupThread(group: BotGroup): Promise<void> {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const environmentId = runtimeTargetEnvironmentId(botTarget(group))
  const openTab =
    environmentId !== null && serverLayoutApplyRoute(environmentId, workspace) === null
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  try {
    const { group: saved, threadId } = await callBotGroupRpc<{ group: BotGroup; threadId: string }>(
      group,
      'bots.groups.newThread',
      openTab ? { groupId: group.id } : { groupId: group.id, openTab: false }
    )
    await refreshBotHostGroups(group.hostId)
    const label = botGroupRoomLabel(saved, threadId)
    const current = () => !intent.moved()
    if (current() && (await openBotGroupRoom(saved, threadId, label, current))) {
      return
    }
    if (!roomTab(useAppStore.getState(), saved, threadId)) {
      await addRoomTab(saved, threadId, label, false)
    }
  } finally {
    intent.stop()
  }
}

/** A room whose home can't open; a blocked path has already shown its own notice. */
export class BotGroupRoomUnavailableError extends Error {
  constructor(
    message: string,
    readonly userNotified: boolean
  ) {
    super(message)
  }
}

/** Opens one room of the group, the original or a thread, focusing its tab or adding it. */
export async function openBotGroupRoom(
  group: BotGroup,
  requestedRoomId: string | undefined,
  label: string,
  current: () => boolean,
  signal?: AbortSignal,
  completion: 'submitted' | 'shown' = 'submitted'
): Promise<boolean> {
  try {
    await waitForPromiseWithSignal(
      useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(group))
      }),
      signal
    )
  } catch (error) {
    if (current() && !signal?.aborted) {
      throw error
    }
  }
  if (!current() || signal?.aborted) {
    return false
  }
  // Group homes are not sidebar rows, so there is nothing to reveal.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(group.folderWorkspaceId, {
    executionHostId: group.hostId,
    revealInSidebar: false
  })
  if ('refused' in outcome) {
    throw new BotGroupRoomUnavailableError(
      translate(
        'bots.groups.homeUnavailable',
        'The home workspace for “{{name}}” on {{host}} is unavailable.',
        {
          name: group.name,
          host: selectExecutionHostDisplayLabel(useAppStore.getState(), group.hostId)
        }
      ),
      outcome.refused.failureNotified
    )
  }
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const state = useAppStore.getState()
  const roomId = requestedRoomId ?? group.id
  const active = requestedRoomId === undefined ? state.getActiveTab(workspace) : null
  const existing =
    active?.contentType === 'room' &&
    group.threads?.some((thread) => thread.id === active.entityId) &&
    isTabOwnedByThisWindow(workspace, active.id, group.hostId)
      ? active
      : roomTab(state, group, roomId)
  if (existing) {
    showRoomTab(workspace, existing.id, group.hostId)
    return true
  }
  return addRoomTab(group, roomId, label, true, signal, completion)
}

async function addRoomTab(
  group: BotGroup,
  roomId: string,
  label: string,
  activate: boolean,
  signal?: AbortSignal,
  completion: 'submitted' | 'shown' = 'submitted'
): Promise<boolean> {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const state = useAppStore.getState()
  const drawHere = (select: boolean, tabId?: string): string =>
    state.createUnifiedTab(workspace, 'room', {
      ...(tabId ? { id: tabId } : {}),
      entityId: roomId,
      executionHostId: group.hostId,
      activate: select,
      label
    }).id
  const groupId =
    state.activeGroupIdByWorktree[workspace] ?? state.ensureWorktreeRootGroup(workspace)
  if (groupId) {
    const tabId = createBrowserUuid()
    // Workspace activation ends the lookup intent. Keep the tab's focus request live until its frame arrives.
    const focus = activate ? watchChatOpenIntent() : null
    const shouldFocus = () => focus !== null && !focus.moved() && !signal?.aborted
    const sent = openContentTabThroughLayoutOwner(state, {
      worktreeId: workspace,
      entityId: roomId,
      command: {
        type: 'openRoomTab',
        tabId,
        botGroupId: roomId,
        groupId,
        ...newGroupSplitOf(state, workspace, groupId, tabId)
      },
      facts: { label },
      shown: (shownId) => {
        if (shouldFocus()) {
          showRoomTab(workspace, shownId, group.hostId)
        }
      },
      drawHere: () => (signal?.aborted ? null : drawHere(shouldFocus(), tabId))
    })
    if (sent && completion === 'shown') {
      const pending = new Promise<string | null>((resolve) => afterPendingTab(tabId, resolve))
      try {
        const shownId = await waitForPromiseWithSignal(pending, signal)
        return shownId !== null && shouldFocus()
      } finally {
        focus?.stop()
      }
    }
    if (focus) {
      afterPendingTab(tabId, focus.stop)
    }
    if (sent) {
      return true
    }
  }
  const drawn = drawHere(activate)
  if (activate) {
    showRoomTab(workspace, drawn, group.hostId)
  }
  return true
}

/** The room in front, the group's or a thread's, for the sidebar's current row. */
export function selectActiveBotGroupRoomId(state: AppState): string | null {
  const tab = selectFrontTab(state)
  return tab?.contentType === 'room' ? tab.entityId : null
}

/** Deletes the group on its host, then closes its room tab. */
export async function deleteBotGroup(group: BotGroup): Promise<void> {
  await callBotRpc(group, 'bots.groups.delete', { groupId: group.id })
  const state = useAppStore.getState()
  for (const roomId of [group.id, ...(group.threads ?? []).map((thread) => thread.id)]) {
    const room = roomTab(state, group, roomId)
    if (room) {
      state.closeUnifiedTab(room.id)
    }
  }
  await refreshBotHostGroups(group.hostId)
}
