/**
 * The review's target branch, which the host never deletes. Why: GitLab merge requests have no
 * GitHub PR data, so the target comes from the provider-neutral review first.
 */
export function mergedBranchDeleteBase(
  review: { baseRefName?: string },
  githubPR: { baseRefName?: string } | null | undefined
): string | undefined {
  return review.baseRefName?.trim() || githubPR?.baseRefName?.trim() || undefined
}
