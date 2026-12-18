import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { namedHostForOwnerRef } from '@/lib/workspace/ownership/resolve-owner'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { pendingChatAccountOwner } from '@/lib/workspace/ownership/visible-account-surface'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { AppState } from '@/store/types'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
import {
  canonicalExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId,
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
  key: string,
  groups: readonly BotGroup[]
): ExecutionHostId | null {
  const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
  if (!parseWorkspaceKey(key) && (state.activeWorkspaceKey || !splitWorktreeId(workspaceId))) {
    return null
  }
  const tab = selectFrontTab(state)
  const owner =
    namedHostForOwnerRef(state, { workspaceId, hostId: tab?.executionHostId }) ??
    recordedWorkspaceOwner(state, workspaceId)
  if (owner || tab?.contentType !== 'room') {
    return owner
  }
  const rooms = groups.filter(
    (group) =>
      folderWorkspaceKey(group.folderWorkspaceId) === workspaceId &&
      findBotGroupRoom([group], tab.entityId)
  )
  return rooms.length === 1 ? rooms[0].hostId : null
}

function withoutHostScope(selection: PaletteFilterSelection): PaletteFilterSelection {
  if ('hostId' in selection) {
    return EMPTY_PALETTE_FILTER
  }
  if (!('sidebar' in selection) || selection.sidebar.hostIds.length === 0) {
    return selection
  }
  // Keeps the sidebar's project filter; only the host scope is dropped.
  const { repoIds } = selection.sidebar
  return repoIds.length > 0 ? { sidebar: { hostIds: [], repoIds } } : EMPTY_PALETTE_FILTER
}

export function worktreeJumpPaletteOpeningFilter(
  state: AppState,
  sharedBotPending: boolean,
  groups: readonly BotGroup[]
): PaletteFilterSelection {
  const selection = workspaceOpeningFilter(state, sharedBotPending, groups)
  return state.settings?.jumpPaletteSearchAllHostsByDefault === true
    ? withoutHostScope(selection)
    : selection
}

function workspaceOpeningFilter(
  state: AppState,
  sharedBotPending: boolean,
  groups: readonly BotGroup[]
): PaletteFilterSelection {
  const key = state.activeWorkspaceKey ?? state.activeWorktreeId
  let hostId: ExecutionHostId | null | undefined
  if (state.modalData.floatingWorkspaceFocused === true) {
    hostId = getFixedWorkspaceOperationRoute(FLOATING_TERMINAL_WORKTREE_ID)?.executionHostId
  } else if (sharedBotPending || state.activeView === 'skills') {
    return EMPTY_PALETTE_FILTER
  } else if (state.activePendingCreationId && selectWorktreeCreationSurfaceShown(state)) {
    hostId = pendingChatAccountOwner(state, state.activePendingCreationId).hostId
  } else if (state.activeView !== 'terminal' || !key) {
    return { sidebar: buildPaletteFilterFromSidebarScope(state) }
  } else {
    hostId = workspaceViewHost(state, key, groups)
  }
  const host = parseRoutableExecutionHostId(canonicalExecutionHostId(hostId))
  return host ? { hostId: host.id } : EMPTY_PALETTE_FILTER
}

export function readWorktreeJumpPaletteOpeningFilter(): PaletteFilterSelection {
  return worktreeJumpPaletteOpeningFilter(
    useAppStore.getState(),
    readSharedBotPendingBot() !== null,
    readBotGroups()
  )
}
