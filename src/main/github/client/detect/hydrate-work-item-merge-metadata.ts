import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type { GhExecOptions } from './../github-exec-scope'
import { detectRepositoryMergeMetadata } from './repository-merge-metadata'
import { withGitHubOperationSlot } from '../../execution/github-operation-slots'
import type { MainWorkItem } from './../map/work-item-field-coercion'
export async function hydrateWorkItemRepositoryMergeMetadata(
  items: MainWorkItem[],
  ownerRepo: OwnerRepo | null,
  ghOptions: GhExecOptions,
  executionScope?: string
): Promise<MainWorkItem[]> {
  const hasPullRequest = items.some((item) => item.type === 'pr')
  if (!ownerRepo || !hasPullRequest) {
    return items
  }
  // Repository-scoped settings share one probe instead of per-PR GraphQL fan-out.
  // Why the slot is here and not in detectRepositoryMergeMetadata: its other callers already hold one.
  const mergeMetadata = await withGitHubOperationSlot(() =>
    detectRepositoryMergeMetadata(ownerRepo, undefined, ghOptions, executionScope)
  )
  if (
    !mergeMetadata.mergeMethodSettings &&
    mergeMetadata.autoMergeAllowed === null &&
    mergeMetadata.viewerCanMerge === null
  ) {
    return items
  }
  return items.map((item) =>
    item.type === 'pr'
      ? {
          ...item,
          ...(mergeMetadata.autoMergeAllowed !== null
            ? { autoMergeAllowed: mergeMetadata.autoMergeAllowed }
            : {}),
          ...(mergeMetadata.viewerCanMerge !== null
            ? { viewerCanMerge: mergeMetadata.viewerCanMerge }
            : {}),
          ...(mergeMetadata.mergeMethodSettings
            ? { mergeMethodSettings: mergeMetadata.mergeMethodSettings }
            : {})
        }
      : item
  )
}
