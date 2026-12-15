import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { pendingCreationOpensNativeChat } from '@/lib/workspace/creation/pending-worktree-creation'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import { resolveWorkspaceAgent } from '../../../../shared/bots/workspace-agent-resolution'
import {
  canonicalExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  buildPaletteFilterFromSidebarScope,
  EMPTY_PALETTE_FILTER,
  type PaletteFilterSelection
} from './palette-filter'

function workspaceViewHost(
  state: AppState,
  bots: readonly Bot[],
  groups: readonly BotGroup[]
): ExecutionHostId | null | undefined {
  const key = state.activeWorkspaceKey ?? state.activeWorktreeId
  if (!key) {
    return null
  }
  const workspace = parseWorkspaceKey(key)
  if (!workspace && (state.activeWorkspaceKey || !splitWorktreeId(key))) {
    return null
  }
  const tab = selectFrontTab(state)
  const selectedHost = state.activeWorkspaceExecutionHostId ?? undefined
  const tabHost = tab?.executionHostId
  if (tab?.contentType === 'room') {
    if (tabHost) {
      return tabHost
    }
    const rooms = groups.filter(
      (group) =>
        folderWorkspaceKey(group.folderWorkspaceId) === key &&
        (!selectedHost || group.hostId === selectedHost) &&
        findBotGroupRoom([group], tab.entityId)
    )
    return rooms.length === 1 ? rooms[0].hostId : null
  }
  if (tab?.contentType === 'agent-session') {
    const owner =
      tabHost ??
      (state.activeWorktreeId === tab.worktreeId ? selectedHost : undefined) ??
      (tab.worktreeId ? recordedWorkspaceOwner(state, tab.worktreeId) : null)
    if (owner) {
      return structuredAgentSessionOwnerForTab(state, {
        worktreeId: tab.worktreeId,
        executionHostId: owner
      })
    }
  }
  if (workspace?.type !== 'folder') {
    return null
  }
  const qualifiedHost = tabHost ?? selectedHost ?? recordedWorkspaceOwner(state, key)
  if (!qualifiedHost) {
    return null
  }
  const agent = resolveWorkspaceAgent(bots, key, qualifiedHost)
  if (agent) {
    return agent.catalogHostId
  }
  const homes = groups.filter(
    (group) => folderWorkspaceKey(group.folderWorkspaceId) === key && group.hostId === qualifiedHost
  )
  return homes.length === 1 ? homes[0].hostId : null
}

export function worktreeJumpPaletteOpeningFilter(
  state: AppState,
  sharedBotPending: boolean,
  bots: readonly Bot[],
  groups: readonly BotGroup[]
): PaletteFilterSelection {
  let hostId: ExecutionHostId | null | undefined
  if (state.modalData.floatingWorkspaceFocused === true) {
    hostId = getFixedWorkspaceOperationRoute(FLOATING_TERMINAL_WORKTREE_ID)?.executionHostId
  } else if (sharedBotPending) {
    return EMPTY_PALETTE_FILTER
  } else if (state.activePendingCreationId && selectWorktreeCreationSurfaceShown(state)) {
    const creationId = state.activePendingCreationId
    if (pendingCreationOpensNativeChat(state.pendingWorktreeCreations[creationId])) {
      hostId = pendingChatAccountOwner(state, creationId).hostId
    }
  } else if (state.activeView === 'terminal') {
    hostId = workspaceViewHost(state, bots, groups)
  }
  const host = parseRoutableExecutionHostId(canonicalExecutionHostId(hostId))
  return host ? { hostId: host.id } : buildPaletteFilterFromSidebarScope(state)
}

export function readWorktreeJumpPaletteOpeningFilter(): PaletteFilterSelection {
  return worktreeJumpPaletteOpeningFilter(
    useAppStore.getState(),
    readSharedBotPendingBot() !== null,
    readBots(),
    readBotGroups()
  )
}
