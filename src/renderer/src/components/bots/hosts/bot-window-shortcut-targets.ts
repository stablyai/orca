import { selectIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { botWorkerSortBy } from '#shared/bots/sidebar/bot-sidebar-view'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { selectWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import type { VisibleWorktreeShortcutTarget } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { readBots } from '@/lib/bot-catalog'
import { readBotHostIds } from '@/lib/bot-catalog-snapshot'
import { withKeptBotHomes } from '@/lib/bot-host-kept-homes'
import { isBotHostDown } from '@/lib/bot-host-views'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getBotWorkerWorktrees } from '../../../../../shared/bots/workspaces/bot-homes'
import { walkVisibleBotLines } from '../../../../../shared/bots/work/bot-line-lanes'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { HostSectionRow } from '../../../../../shared/sidebar-list/hosts/host-section-rows'
import {
  BOTS_GROUP_KEY,
  getLineageGroupKey,
  getWorktreeLineageGroupKey
} from '../../../../../shared/sidebar-list/sections/group-keys'
import { isActiveSidebarWorkspace } from '../../../../../shared/sidebar-list/selection/active-workspace'
import { rankWorktreesForSort } from '../../../../../shared/sidebar-list/sorting/smart-sort'
import type { BotWindowClaim } from '../../../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { botSmartSortSources } from '../sidebar/ordering/bot-smart-sort-sources'
import { findBotForWindowClaim, findBotHomeForHost } from './use-current-window-bot'
import {
  selectBotStoreInstallationId,
  selectStampedBotWorktrees,
  workerStampsFor
} from '../work/use-bot-worker-statuses'

const BOT_WINDOW_FOLDER_GROUP: ProjectGroup = {
  id: 'bots',
  name: 'Bots',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

/** Shared target order for a bot window's number shortcuts: the bot's home first, then its shown workers. */
export function buildBotWindowShortcutTargets(
  homeWorkspaceKey: string,
  hostId: ExecutionHostId,
  shownWorkers: readonly Worktree[]
): VisibleWorktreeShortcutTarget[] {
  return [
    { id: homeWorkspaceKey, executionHostId: hostId },
    ...shownWorkers.map((worktree) => ({
      id: worktree.id,
      ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
    }))
  ]
}

export function lineHoldsActive(
  line: Worktree,
  childrenByParent: ReadonlyMap<string, Worktree[]>,
  active: { worktreeId: string | null; hostId: ExecutionHostId | null }
): boolean {
  if (!childrenByParent.size) {
    return false
  }
  const children = childrenByParent.get(getWorktreeHostIdentity(line))
  if (!children?.length) {
    return false
  }
  const seen = new Set<string>()
  const queue = [...children]
  for (let index = 0; index < queue.length; index += 1) {
    const child = queue[index]!
    const identity = getWorktreeHostIdentity(child)
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    if (isActiveSidebarWorkspace(child, active)) {
      return true
    }
    queue.push(...(childrenByParent.get(identity) ?? []))
  }
  return false
}

function resolveClaimedBotHome(
  bots: ReturnType<typeof readBots>,
  homes: readonly FolderWorkspace[],
  claim: BotWindowClaim
): FolderWorkspace | null {
  const bot = findBotForWindowClaim(bots, claim)
  const matched = findBotHomeForHost(homes, bot)
  if (matched) {
    return matched
  }
  const parsed = parseWorkspaceKey(claim.homeWorkspaceKey)
  if (parsed?.type !== 'folder') {
    return null
  }
  return (
    homes.find(
      (folder) =>
        folder.id === parsed.folderWorkspaceId && getRepoExecutionHostId(folder) === claim.hostId
    ) ?? null
  )
}

/**
 * Unmounted sidebar rows for a bot window when its sidebar is collapsed, matching the open sidebar's
 * shortcut order across every claimed bot: each bot's home first, then its workers in the chosen order
 * with their expanded child lines; a folded section, a folded bot or a down host lists only its home.
 */
export function computeBotWindowUnmountedRows(
  state: AppState,
  runtimeStatuses: Parameters<typeof selectSidebarChildrenByParentIdentity>[1],
  claims: BotWindowClaim | readonly BotWindowClaim[]
): HostSectionRow[] {
  const claimList = Array.isArray(claims) ? claims : [claims]
  if (claimList.length === 0) {
    return []
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const childrenByParent = selectSidebarChildrenByParentIdentity(state, runtimeStatuses)
  const bots = readBots()
  const homes = withKeptBotHomes(selectFolderWorkspaces(state), readBotHostIds(), bots)
  const stampedRows = selectStampedBotWorktrees(state)
  const now = Date.now()
  const activeWorktreeId =
    state.activeView === 'tasks' || state.activeView === 'activity'
      ? null
      : getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const active = {
    worktreeId: activeWorktreeId,
    hostId: state.activeWorkspaceExecutionHostId ?? null
  }
  const seenRowKeys = new Set<string>()
  const rows: HostSectionRow[] = []
  const sectionFolded = state.collapsedGroups.has(BOTS_GROUP_KEY)

  for (const claim of claimList) {
    const home = resolveClaimedBotHome(bots, homes, claim)
    if (!home) {
      continue
    }
    const homeKey = folderWorkspaceKey(home.id)
    const folderRowKey = `folder:${claim.hostId}:${homeKey}`
    if (!seenRowKeys.has(folderRowKey)) {
      seenRowKeys.add(folderRowKey)
      rows.push({
        type: 'folder-workspace',
        key: `folder:${homeKey}`,
        folderWorkspace: home,
        projectGroup: BOT_WINDOW_FOLDER_GROUP,
        depth: 0,
        groupDepth: 0
      })
    }
    if (
      sectionFolded ||
      state.collapsedGroups.has(getLineageGroupKey(homeKey)) ||
      isBotHostDown(claim.hostId)
    ) {
      continue
    }
    const { childWorktrees, lineageChildrenByParentIdentity } = getBotWorkerWorktrees(
      home,
      childrenByParent,
      workerStampsFor(stampedRows, {
        botId: claim.botId,
        hostId: claim.hostId,
        installationId: selectBotStoreInstallationId(state, runtimeStatuses, claim.hostId)
      })
    )
    const entryKey = botSidebarEntryKey({ hostId: claim.hostId, id: claim.botId })
    const ordered = rankWorktreesForSort({
      worktrees: [...childWorktrees],
      sortBy: botWorkerSortBy(state.botSidebarView, entryKey),
      latched: false,
      repoMap,
      now,
      sources: botSmartSortSources(state)
    }).sorted

    const activeLine = activeWorktreeId
      ? ordered.find(
          (worktree) =>
            isActiveSidebarWorkspace(worktree, active) ||
            lineHoldsActive(worktree, lineageChildrenByParentIdentity, active)
        )
      : undefined

    const shownWorkers = state.botSidebarView.hideSleepingWorkers
      ? ordered.filter(
          (worktree) =>
            worktree === activeLine ||
            getWorkspaceMarkerWindowKey(worktree.id, worktree.hostId ?? home.executionHostId) !==
              null ||
            !selectIsSleepingWorktree(state, worktree.id)
        )
      : ordered

    walkVisibleBotLines(
      shownWorkers,
      (line) => lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? [],
      getWorktreeHostIdentity,
      {
        isCollapsed: (line) => state.collapsedGroups.has(getWorktreeLineageGroupKey(line)),
        needsYou: (line) => selectWorktreeActivityStatus(state, line.id) === 'permission',
        onVisit: (worktree, depth, children, lineageCollapsed) => {
          const rowKey = getWorktreeHostIdentity(worktree)
          if (seenRowKeys.has(rowKey)) {
            return
          }
          seenRowKeys.add(rowKey)
          rows.push({
            type: 'item',
            rowKey,
            sectionKey: `bot:${claim.botId}`,
            worktree,
            repo: repoMap.get(worktree.repoId),
            depth,
            groupDepth: 0,
            isLastLineageChild: false,
            lineageChildCount: children.length,
            lineageGroupKey: getWorktreeLineageGroupKey(worktree),
            lineageCollapsed
          })
        }
      }
    )
  }
  return rows
}
