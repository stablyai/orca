import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { pendingCreationOpensNativeChat } from '@/lib/workspace/creation/pending-worktree-creation'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { settledSkillDiscoveryEnvironmentId } from '@/hooks/skills/discovery/use-active-skill-discovery-runtime-target'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  getRuntimeTargetHostId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../shared/bot-types'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '../../../../shared/bots/workspace-agent-resolution'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { parsePersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { isTeammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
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
  const home = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const tab = selectFrontTab(state)
  const selectedHost = state.activeWorkspaceExecutionHostId ?? undefined
  const tabHost = tab?.executionHostId
  if (tab?.contentType === 'room') {
    if (tabHost) {
      return tabHost
    }
    const rooms = groups.filter(
      (group) =>
        folderWorkspaceKey(group.folderWorkspaceId) === home &&
        (!selectedHost || group.hostId === selectedHost) &&
        findBotGroupRoom([group], tab.entityId)
    )
    return rooms.length === 1 ? rooms[0].hostId : null
  }
  let chatHost: ExecutionHostId | null = null
  if (tab?.contentType === 'agent-session') {
    // Legacy routing can default to local when no workspace record names an owner.
    if (tabHost || getKnownExecutionHostIdForWorktree(state, tab.worktreeId)) {
      chatHost = structuredAgentSessionOwnerForTab(state, tab)
      if (!parsePersonWorkspaceKey(tab.worktreeId)) {
        return chatHost
      }
    }
  }
  if (
    !key ||
    !workspaceMayHaveAgent(key) ||
    (!selectedHost && !tabHost && isTwinWorkspace(state, home))
  ) {
    return null
  }
  const qualifiedHost = tabHost ?? selectedHost ?? chatHost ?? undefined
  const person = parsePersonWorkspaceKey(key)
  const homes = person
    ? []
    : groups.filter(
        (group) =>
          folderWorkspaceKey(group.folderWorkspaceId) === home &&
          (!qualifiedHost || group.hostId === qualifiedHost)
      )
  if (!qualifiedHost || isTeammateViewHostId(qualifiedHost)) {
    const matches = bots.filter(
      (bot) =>
        folderWorkspaceKey(bot.folderWorkspaceId) === home && (!person || bot.id === person.botId)
    )
    if (matches.length + homes.length > 1) {
      return null
    }
  }
  const agent = resolveWorkspaceAgent(bots, key, qualifiedHost)
  if (agent || person) {
    return agent?.catalogHostId
  }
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
  } else if (state.activeView === 'skills') {
    const owner = settledSkillDiscoveryEnvironmentId(state)
    if (owner !== undefined) {
      hostId = getRuntimeTargetHostId(runtimeTargetForOwnerEnvironment(owner))
    }
  } else if (state.activeView === 'terminal') {
    hostId = workspaceViewHost(state, bots, groups)
  }
  const host = parseRoutableExecutionHostId(hostId)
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
