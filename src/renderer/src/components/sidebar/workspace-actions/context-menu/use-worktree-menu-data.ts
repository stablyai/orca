import { selectBotsEnabled } from '@/lib/bots-enabled'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { shallow } from '@/store/shallow'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectSidebarChildrenByParentIdentity,
  selectSidebarLineageParentIdentities
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '#shared/worktree/types'
import { selectWorkspaceShowsUnread } from '../../workspace-card/slots/worktree-card-slot-rollup'

function selectWorktreeMenuData(state: AppState, statuses: RuntimeStatuses, worktree: Worktree) {
  const byRepo = selectWorktreesByRepo(state)
  return {
    repoMap: getIndexedRepoMap(state.repos),
    worktreeMap: getIndexedWorktreeMap(byRepo),
    allWorktrees: getIndexedAllWorktrees(byRepo),
    worktreeLineageById: state.worktreeLineageById,
    workspaceLineageByChildKey: state.workspaceLineageByChildKey,
    crossStoreLineageByStoreKey: state.crossStoreLineageByStoreKey,
    parentIdentities: selectSidebarLineageParentIdentities(state, statuses),
    childrenByParentIdentity: selectSidebarChildrenByParentIdentity(state, statuses),
    botsEnabled: selectBotsEnabled(state),
    showsUnread: selectWorkspaceShowsUnread(state, worktree),
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    browserTabsByWorktree: state.browserTabsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    structuredChatSleptAtByPaneKey: state.structuredChatSleptAtByPaneKey,
    deleteStateByWorktreeId: state.deleteStateByWorktreeId
  }
}

export type WorktreeMenuData = ReturnType<typeof selectWorktreeMenuData>

const tabsByWorktree: AppState['tabsByWorktree'] = {}
const ptyIdsByTabId: AppState['ptyIdsByTabId'] = {}
const browserTabsByWorktree: AppState['browserTabsByWorktree'] = {}
const unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'] = {}
const CLOSED_MENU: WorktreeMenuData = {
  repoMap: new Map(),
  worktreeMap: new Map(),
  allWorktrees: [],
  worktreeLineageById: {},
  workspaceLineageByChildKey: {},
  crossStoreLineageByStoreKey: {},
  parentIdentities: undefined,
  childrenByParentIdentity: new Map(),
  botsEnabled: false,
  showsUnread: false,
  tabsByWorktree,
  ptyIdsByTabId,
  browserTabsByWorktree,
  unifiedTabsByWorktree,
  agentStatusByPaneKey: acceptedAgentStatuses(),
  structuredChatSleptAtByPaneKey: {},
  deleteStateByWorktreeId: {}
}

// Every sidebar row owns a menu. Only the open one needs live action data.
export function useWorktreeMenuData(menuOpen: boolean, worktree: Worktree): WorktreeMenuData {
  return useAppStoreWithHostStatusesWhen(
    menuOpen,
    (state, statuses) => selectWorktreeMenuData(state, statuses, worktree),
    CLOSED_MENU,
    shallow
  )
}
