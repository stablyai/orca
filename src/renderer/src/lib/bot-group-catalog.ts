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
import { createNonSecureContextUuid as createBrowserUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type { AppState } from '../store/types'
import {
  selectActiveTabForWorktree,
  selectFrontTab
} from '../store/slices/tabs/active-tab-selection'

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

function activateBotGroupHome(group: BotGroup): void {
  // Group homes are not sidebar rows, so there is nothing to reveal.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(group.folderWorkspaceId, {
    executionHostId: group.hostId,
    revealInSidebar: false,
    // A group home's surface is its room tab, never a seeded terminal.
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

/** Opens the group's home on its active tab, falling back to its original room when it has none.
 *  A named thread opens that thread's room instead. */
export async function openBotGroup(group: BotGroup, threadId?: string): Promise<void> {
  if (threadId) {
    await openBotGroupRoom(group, threadId, botGroupRoomLabel(group, threadId))
    return
  }
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  try {
    const workspace = folderWorkspaceKey(group.folderWorkspaceId)
    if (!useAppStore.getState().getKnownWorktreeById(workspace, group.hostId)) {
      try {
        await useAppStore.getState().fetchFolderWorkspaces({
          runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(group))
        })
      } catch (error) {
        if (!intent.moved()) {
          throw error
        }
        return
      }
      if (intent.moved()) {
        return
      }
    }
    intent.navigate(() => activateBotGroupHome(group))
    const activeTab = selectActiveTabForWorktree(useAppStore.getState(), workspace)
    if (activeTab) {
      if (activeTab.contentType === 'room') {
        requestNativeChatComposerFocus(activeTab.id)
      }
      return
    }
    await openBotGroupRoom(group, group.id, group.name, () => !intent.moved())
  } finally {
    intent.stop()
  }
}

/** A new thread in the group, opened in its own room tab beside the others. */
export async function startBotGroupThread(group: BotGroup): Promise<void> {
  const { group: saved, threadId } = await callBotGroupRpc<{ group: BotGroup; threadId: string }>(
    group,
    'bots.groups.newThread',
    { groupId: group.id }
  )
  await refreshBotHostGroups(group.hostId)
  await openBotGroupRoom(saved, threadId, botGroupRoomLabel(saved, threadId))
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
  roomId: string,
  label: string,
  current?: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const ownsIntent = current === undefined && signal === undefined
  if (ownsIntent) {
    cancelPendingBotThreadOpen()
  }
  const intent = ownsIntent ? watchChatOpenIntent() : undefined
  const isCurrent = (): boolean => current?.() !== false && !signal?.aborted && !intent?.moved()
  const navigate = <T>(action: () => T): T => (intent ? intent.navigate(action) : action())
  try {
    try {
      await waitForPromiseWithSignal(
        useAppStore.getState().fetchFolderWorkspaces({
          runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(group))
        }),
        signal
      )
    } catch (error) {
      if (isCurrent()) {
        throw error
      }
      return false
    }
    if (!isCurrent()) {
      return false
    }
    navigate(() => activateBotGroupHome(group))
    const workspace = folderWorkspaceKey(group.folderWorkspaceId)
    const state = useAppStore.getState()
    const existing = roomTab(state, group, roomId)
    if (existing) {
      navigate(() => showRoomTab(workspace, existing.id))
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
      const sent = navigate(() =>
        openContentTabThroughLayoutOwner(state, {
          worktreeId: workspace,
          entityId: roomId,
          command: { type: 'openRoomTab', tabId, botGroupId: roomId, groupId },
          facts: { label },
          shown: (shownId) => showRoomTab(workspace, shownId),
          drawHere: () => drawHere(tabId)
        })
      )
      if (sent) {
        return true
      }
    }
    navigate(() => showRoomTab(workspace, drawHere()))
    return true
  } finally {
    intent?.stop()
  }
}

/** The room in front, the group's or a thread's, for the sidebar's current row. */
export function selectActiveBotGroupRoomId(
  state: Parameters<typeof selectFrontTab>[0]
): string | null {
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
