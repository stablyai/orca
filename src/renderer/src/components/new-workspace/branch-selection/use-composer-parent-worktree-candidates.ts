import { useMemo } from 'react'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { useAppStore } from '@/store/index'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getCyclicProjectedWorktreeLineageIds } from '../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import {
  sharesWorktreeLineageBoundary,
  type WorktreeLineageBoundary
} from '../../../../../shared/worktree/lineage/resolved-worktree-lineage'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isCrossStoreCreateParent } from '@/components/sidebar/workspace-actions/parenting/worktree-parent-candidates'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { buildProjectGroupingIndex } from '../../../../../shared/sidebar-list/sections/project-section-grouping'
import { getLogicalRepoOrderRankById } from '../../../../../shared/sidebar-list/sections/project-section-order'
import { getFolderWorkspaceSubtreeIds } from './composer-parent-worktree-subtree'
import {
  groupParentCandidatesByProject,
  type ParentCandidateGroup
} from './composer-parent-worktree-project-groups'

type ComposerParentWorktreeCandidates = {
  groups: ParentCandidateGroup[]
  /** Every candidate in group order, so search ties keep project order. */
  candidates: Worktree[]
  valueOf: (candidate: Worktree) => string
  isCrossStoreCandidate: (candidate: Worktree) => boolean
}

/** Workspaces a new workspace may nest under, ordered for the composer's "Nest under" picker. */
export function useComposerParentWorktreeCandidates({
  repoId,
  executionHostId,
  activeFolderWorkspaceId
}: {
  repoId: string
  executionHostId?: ExecutionHostId | null
  activeFolderWorkspaceId: string | null
}): ComposerParentWorktreeCandidates {
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const repoMap = useRepoMap()
  const worktreeLineageById = useAppStore((s) => s.worktreeLineageById)
  const workspaceLineageByChildKey = useAppStore((s) => s.workspaceLineageByChildKey)
  const projectOrderBy = useAppStore((s) => s.projectOrderBy)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const projectIndex = useMemo(
    () =>
      buildProjectGroupingIndex({
        projects: projectHostSetupProjection.projects,
        projectHostSetups: projectHostSetupProjection.setups
      }),
    [projectHostSetupProjection]
  )
  const repoOrder = useMemo(() => getLogicalRepoOrderRankById([...repoMap.keys()]), [repoMap])

  return useMemo(() => {
    // Legacy rows inherit their real repo host, including candidates from another project.
    const childRepo = repoMap.get(repoId)
    const childBoundary: WorktreeLineageBoundary = {
      hostId: executionHostId ?? (childRepo ? getRepoExecutionHostId(childRepo) : undefined)
    }
    const isCrossStoreCandidate = (candidate: Worktree): boolean =>
      isCrossStoreCreateParent(childBoundary.hostId, candidate)
    const worktreeMap = getIndexedWorktreeMap(worktreesByRepo)
    const cyclicLineageIds = getCyclicProjectedWorktreeLineageIds(worktreeLineageById, worktreeMap)
    const folderSubtreeIds = activeFolderWorkspaceId
      ? getFolderWorkspaceSubtreeIds(
          activeFolderWorkspaceId,
          workspaceLineageByChildKey,
          worktreeLineageById,
          worktreeMap
        )
      : null
    const listed = getIndexedAllWorktrees(worktreesByRepo).filter(
      (candidate) =>
        !candidate.isArchived &&
        !isWorktreeRetiredByRemoval(candidate) &&
        ((folderSubtreeIds === null && isCrossStoreCandidate(candidate)) ||
          (sharesWorktreeLineageBoundary(childBoundary, {
            ...candidate,
            hostId: getWorktreeExecutionHostId(candidate, repoMap.get(candidate.repoId))
          }) &&
            !cyclicLineageIds.has(candidate.id) &&
            (folderSubtreeIds === null || folderSubtreeIds.has(candidate.id))))
    )
    // Parents may live in any project (#28942); grouping keeps same-named workspaces apart.
    const groups = groupParentCandidatesByProject(listed, {
      repoMap,
      projectIndex,
      repoOrder,
      projectOrderBy,
      selectedRepoId: repoId,
      isCrossStoreCandidate
    })
    return {
      groups,
      candidates: groups.flatMap((group) => group.candidates),
      valueOf: (candidate: Worktree): string =>
        isCrossStoreCandidate(candidate) ? getWorktreeHostIdentity(candidate) : candidate.id,
      isCrossStoreCandidate
    }
  }, [
    activeFolderWorkspaceId,
    executionHostId,
    projectIndex,
    projectOrderBy,
    repoId,
    repoMap,
    repoOrder,
    workspaceLineageByChildKey,
    worktreeLineageById,
    worktreesByRepo
  ])
}
