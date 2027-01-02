/** Reviewer clones (folder workspaces) mapped to the worker worktree they copy, so a clone takes
 *  that worker repo's trust. A start's link is held here until its attachment is recorded. */
const startingSources = new Map<string, string>()
let recordedSource: ((folderWorkspaceId: string) => string | undefined) | undefined

/** The recorded attachments' lookup, installed by the runtime that owns them. */
export function installRecordedReviewCloneSources(
  lookup: (folderWorkspaceId: string) => string | undefined
): void {
  recordedSource = lookup
}

export function setStartingReviewCloneSource(folderWorkspaceId: string, worktreeId: string): void {
  startingSources.set(folderWorkspaceId, worktreeId)
}

export function clearStartingReviewCloneSource(folderWorkspaceId: string): void {
  startingSources.delete(folderWorkspaceId)
}

export function reviewCloneTrustSource(folderWorkspaceId: string): string | undefined {
  return startingSources.get(folderWorkspaceId) ?? recordedSource?.(folderWorkspaceId)
}
