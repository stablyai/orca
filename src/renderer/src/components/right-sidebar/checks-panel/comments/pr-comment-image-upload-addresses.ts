import type { GitHubImageUploadAddress } from '@/components/github/github-image-upload'
import {
  forgeCredentialTarget,
  forgeOwnerHostIdForWorkspace
} from '@/runtime/source-control/forge/forge-credential-target'
import type { ChecksPanelActiveContentModel } from '../presentation/active-content-props'

/** Where images pasted into a new or edited comment upload; resolved on paste, since an owner mismatch throws. */
export function prCommentImageUploadAddresses({
  pr,
  repo,
  worktree
}: Pick<ChecksPanelActiveContentModel, 'pr' | 'repo'> & {
  worktree: ChecksPanelActiveContentModel['activeWorktree']
}): {
  imageUploadAddress: (() => GitHubImageUploadAddress) | undefined
  editImageUploadAddress: (() => GitHubImageUploadAddress) | undefined
} {
  if (!pr || !repo) {
    return { imageUploadAddress: undefined, editImageUploadAddress: undefined }
  }
  const prRepo = pr.prRepo
  const ownerRuntime = (): GitHubImageUploadAddress['runtime'] =>
    forgeCredentialTarget({
      repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, worktree)
    })
  return {
    imageUploadAddress: () => ({
      runtime: ownerRuntime(),
      target: { kind: 'repo', repo: repo.id, source: 'origin', ownerRepo: prRepo ?? undefined }
    }),
    editImageUploadAddress: prRepo
      ? () => ({
          runtime: ownerRuntime(),
          target: { kind: 'slug', ...prRepo, wakeWslDistro: true }
        })
      : undefined
  }
}
