import type { BotGroup } from '../../../shared/bots/bot-group'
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
import {
  afterPendingTab,
  isEntityOpenPending,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from './agent-session/open/chat-open-intent'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import { onWorkspaceActivation } from './workspace/activation/workspace-activation-signal'
import type { AppState } from '../store/types'
import { selectFrontTab } from '../store/slices/tabs/active-tab-selection'

/** The tab of one room in the group: the original room's, or a thread's. */
function roomTab(state: AppState, group: Pick<BotGroup, 'folderWorkspaceId'>, roomId: string) {
  return state.unifiedTabsByWorktree[folderWorkspaceKey(group.folderWorkspaceId)]?.find(
    (tab) => tab.contentType === 'room' && tab.entityId === roomId
  )
}

function showRoomTab(workspace: string, tabId: string): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(workspace, groupId)
  }
  state.activateTab(tabId, { worktreeId: workspace })
  state.setActiveTabType('agent-session', workspace)
}

/** Opens the group's home and focuses one room's tab there, the original room's unless a thread is
 *  named, adding the tab the first time. */
export async function openBotGroup(group: BotGroup, threadId?: string): Promise<void> {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  await openBotGroupRoom(group, threadId ?? group.id, botGroupRoomLabel(group, threadId))
}

const startingBotGroupThreads = new Map<string, Promise<void>>()

/** A new thread in the group, opened in its own room tab beside the others. */
export function startBotGroupThread(group: BotGroup): Promise<void> {
  const key = `${group.hostId}:${group.id}`
  const pending = startingBotGroupThreads.get(key)
  if (pending) {
    return pending
  }
  const run = (async () => {
    const { group: saved, threadId } = await callBotGroupRpc<{ group: BotGroup; threadId: string }>(
      group,
      'bots.groups.newThread',
      { groupId: group.id }
    )
    await refreshBotHostGroups(group.hostId)
    await openBotGroupRoom(saved, threadId, botGroupRoomLabel(saved, threadId))
  })().finally(() => {
    if (startingBotGroupThreads.get(key) === run) {
      startingBotGroupThreads.delete(key)
    }
  })
  startingBotGroupThreads.set(key, run)
  return run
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

function activateBotGroupHome(group: BotGroup): void {
  // Group homes are not sidebar rows, so there is nothing to reveal.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(group.folderWorkspaceId, {
    executionHostId: group.hostId,
    revealInSidebar: false,
    providesInitialSurface: true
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
}

/** Opens one room of the group, the original or a thread, focusing its tab or adding it. */
export async function openBotGroupRoom(
  group: BotGroup,
  roomId: string,
  label: string,
  current?: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    await waitForPromiseWithSignal(
      useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(group))
      }),
      signal
    )
  } catch (error) {
    if (current?.() !== false && !signal?.aborted) {
      throw error
    }
  }
  if (current?.() === false || signal?.aborted) {
    return false
  }
  activateBotGroupHome(group)
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  let state = useAppStore.getState()
  let existing = roomTab(state, group, roomId)
  if (existing && isTabClosePending(existing.id)) {
    const closingTabId = existing.id
    let superseded = false
    const stopWatchingActivation = onWorkspaceActivation(() => {
      superseded = true
    })
    try {
      await waitForPromiseWithSignal(
        new Promise<void>((resolve) => afterPendingTab(closingTabId, () => resolve())),
        signal
      )
    } catch (error) {
      if (current?.() !== false && !signal?.aborted) {
        throw error
      }
      return false
    } finally {
      stopWatchingActivation()
    }
    if (current?.() === false || signal?.aborted || superseded) {
      return false
    }
    state = useAppStore.getState()
    if (state.activeWorktreeId === null) {
      // Closing the home's last tab clears activeWorktreeId; restore it while this open still owns navigation.
      activateBotGroupHome(group)
      state = useAppStore.getState()
    } else if (state.activeWorktreeId !== workspace) {
      // A newer workspace selection arrived while waiting for the close; preserve it.
      return false
    }
    existing = roomTab(state, group, roomId)
  }
  if (existing) {
    showRoomTab(workspace, existing.id)
    return true
  }
  if (isEntityOpenPending(workspace, roomId)) {
    return true
  }
  const drawHere = (tabId?: string): string =>
    state.createUnifiedTab(workspace, 'room', {
      ...(tabId ? { id: tabId } : {}),
      entityId: roomId,
      executionHostId: group.hostId,
      label
    }).id
  const groupId =
    state.activeGroupIdByWorktree[workspace] ?? state.ensureWorktreeRootGroup(workspace)
  if (groupId) {
    const tabId = createBrowserUuid()
    const sent = openContentTabThroughLayoutOwner(state, {
      worktreeId: workspace,
      entityId: roomId,
      command: { type: 'openRoomTab', tabId, botGroupId: roomId, groupId },
      facts: { label },
      shown: (shownId) => showRoomTab(workspace, shownId),
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      return true
    }
  }
  showRoomTab(workspace, drawHere())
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
