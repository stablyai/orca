// Drafts outlive the panel's popover and component remounts; keyed per worktree and repository.
const drafts = new Map<string, string>()

function draftKey(worktreeId: string, repositoryPath: string): string {
  return `${worktreeId}\0${repositoryPath}`
}

export function readNestedRepositoryCommitDraft(
  worktreeId: string,
  repositoryPath: string
): string {
  return drafts.get(draftKey(worktreeId, repositoryPath)) ?? ''
}

export function writeNestedRepositoryCommitDraft(
  worktreeId: string,
  repositoryPath: string,
  message: string
): void {
  const key = draftKey(worktreeId, repositoryPath)
  if (message) {
    drafts.set(key, message)
  } else {
    drafts.delete(key)
  }
}
