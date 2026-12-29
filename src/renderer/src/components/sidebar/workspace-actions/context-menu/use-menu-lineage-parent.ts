import { useMemo } from 'react'
import type { WorktreeMenuData } from './use-worktree-menu-data'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getCyclicProjectedWorktreeLineageIds,
  getLineageRenderInfo
} from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { readInlineFolderLineage } from '#shared/worktree/lineage/folder-lineage-parents'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getEligibleWorktreeParents } from '../parenting/worktree-parent-candidates'
import { useEligibleFolderParents } from '../parenting/use-eligible-folder-parents'
import { useBotOwnerMatcher } from '@/components/bots/workspaces/use-worktree-bot'
import { isTopLevelBotWorkspace } from '../../../../../../shared/bots/workspaces/bot-homes'
import { EMPTY_CYCLIC_LINEAGE_IDS, hasWorktreeParentLink } from './worktree-context-menu-policy'

/** The menu's parent facts: its links (a parent on another machine included), the parent to open,
 * and how many parents Set Parent offers. Closed menus read empty maps. */
export function useMenuLineageParent(args: {
  menuOpen: boolean
  worktree: Worktree
  activeContextWorktrees: readonly Worktree[]
  data: WorktreeMenuData
}) {
  const { menuOpen, worktree, activeContextWorktrees, data } = args
  const {
    allWorktrees,
    worktreeMap,
    repoMap,
    worktreeLineageById,
    workspaceLineageByChildKey,
    crossStoreLineageByStoreKey,
    parentIdentities,
    botsEnabled
  } = data
  const matchBotOwner = useBotOwnerMatcher(
    botsEnabled &&
      Boolean(worktree.botOwner && !worktree.botOwner.released && !isTopLevelBotWorkspace(worktree))
  )
  const hasLineageLink = (item: Worktree, matchOwner?: typeof matchBotOwner): boolean =>
    hasWorktreeParentLink(
      item,
      worktreeLineageById,
      workspaceLineageByChildKey,
      crossStoreLineageByStoreKey,
      matchOwner
    ) ||
    (menuOpen && Boolean(readInlineFolderLineage(item)))
  const cyclicLineageIds = useMemo(
    () =>
      menuOpen
        ? getCyclicProjectedWorktreeLineageIds(worktreeLineageById, worktreeMap)
        : EMPTY_CYCLIC_LINEAGE_IDS,
    [menuOpen, worktreeLineageById, worktreeMap]
  )
  // Path-derived IDs can be reused; require the same instance check as grouped-row parent navigation.
  const lineageInfo = useMemo(
    () => getLineageRenderInfo(worktree, worktreeLineageById, worktreeMap, cyclicLineageIds),
    [cyclicLineageIds, worktree, worktreeLineageById, worktreeMap]
  )
  const validParent = useMemo(() => {
    if (lineageInfo.state === 'valid') {
      return lineageInfo.parent
    }
    const parentIdentity = parentIdentities?.get(getWorktreeHostIdentity(worktree))
    return parentIdentity === undefined
      ? null
      : (allWorktrees.find((row) => getWorktreeHostIdentity(row) === parentIdentity) ?? null)
  }, [allWorktrees, lineageInfo, parentIdentities, worktree])
  const folderParentCount = useEligibleFolderParents(worktree, menuOpen).length
  const eligibleParentCount = useMemo(
    () =>
      menuOpen
        ? getEligibleWorktreeParents({
            child: worktree,
            worktrees: allWorktrees,
            lineageById: worktreeLineageById,
            worktreeMap,
            repoMap,
            cyclicLineageIds,
            parentIdentities
          }).length + folderParentCount
        : 0,
    [
      allWorktrees,
      cyclicLineageIds,
      folderParentCount,
      menuOpen,
      parentIdentities,
      repoMap,
      worktree,
      worktreeLineageById,
      worktreeMap
    ]
  )
  return {
    hasParentLink: hasLineageLink(worktree, matchBotOwner),
    hasAnyContextLineage: activeContextWorktrees.some((item) => hasLineageLink(item)),
    cyclicLineageIds,
    validParent,
    eligibleParentCount
  }
}
