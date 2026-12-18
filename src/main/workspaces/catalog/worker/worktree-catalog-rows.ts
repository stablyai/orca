import { composeWorktreeId } from '../../../../shared/worktree/id'
import { automaticWorktreeDisplayName } from '../../../../shared/worktree/metadata/display-name-provenance'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  areRuntimePathsEqual,
  buildKnownOrcaWorkspaceLayouts,
  classifyWorktreeOwnership
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources,
  type WorktreeVisibilitySourceMatch
} from '../../../../shared/worktree/visibility/visibility-sources'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import {
  META_FLAG_STRONG_ORCA,
  type BuildDetectedGitWorktreesRequest,
  type ComputedDetectedGitWorktreeRow
} from './worktree-catalog-worker-protocol'

type CheckoutFacts = {
  selected: boolean
  imported: boolean
  visibilitySource: WorktreeVisibilitySourceMatch | null
}

// Both the hosted worker and sidecar use the same ownership, visibility, and label policy.
export function projectCatalogRows(
  {
    repo,
    settings,
    metaFlagsById
  }: Pick<BuildDetectedGitWorktreesRequest, 'repo' | 'settings' | 'metaFlagsById'>,
  liveWorktrees: GitWorktreeInfo[],
  importedPaths?: readonly string[],
  facts?: readonly CheckoutFacts[]
): ComputedDetectedGitWorktreeRow[] {
  const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
  const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
  const sourceMatcher = facts
    ? undefined
    : createWorktreeVisibilitySourceMatcher(
        [repo.path, ...liveWorktrees.map((w) => w.path)],
        resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
        resolveConfiguredWorktreeBasePaths(repo)
      )
  const { displayName: projectName } = repo
  return liveWorktrees.map((gitWorktree, index) => {
    const { branch, path } = gitWorktree
    const id = composeWorktreeId(repo.id, path)
    const fact = facts?.[index]
    const visibilitySource = fact ? fact.visibilitySource : sourceMatcher?.(path)
    const ownership = classifyWorktreeOwnership({
      repo,
      worktree: gitWorktree,
      hasStrongOrcaMeta: ((metaFlagsById[id] ?? 0) & META_FLAG_STRONG_ORCA) !== 0,
      settings,
      knownOrcaLayouts,
      visibilitySource
    })
    const selectedCheckout = fact?.selected ?? areRuntimePathsEqual(path, repo.path)
    return {
      id,
      gitWorktree,
      ownership,
      selectedCheckout,
      visible: shouldShowWorktree({
        worktree: gitWorktree,
        ownership,
        repo,
        isLegacyRepoForVisibility,
        isSelectedCheckout: selectedCheckout,
        importedExternalWorktreePaths: fact?.imported ? [path] : importedPaths,
        visibilityDefaults: settings.worktreeVisibilityDefaults,
        visibilitySource
      }),
      ...(visibilitySource ? { visibilitySource } : {}),
      branchShort: branch.replace(/^refs\/heads\//, ''),
      automaticDisplayName: automaticWorktreeDisplayName({ branch, projectName, path })
    }
  })
}
