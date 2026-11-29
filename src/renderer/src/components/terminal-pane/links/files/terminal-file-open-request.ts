import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { worktreeCreationOwnershipGeneration } from '@/lib/workspace/creation/worktree-creation-ownership-generation'

export function beginTerminalFileOpenRequest(
  creationAtClick = worktreeCreationOwnershipGeneration()
): () => boolean {
  const isLatest = beginLinkOpenRequest()
  return () => isLatest() && worktreeCreationOwnershipGeneration() === creationAtClick
}
