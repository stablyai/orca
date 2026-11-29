import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { worktreeCreationOwnershipGeneration } from '@/lib/workspace/creation/worktree-creation-ownership-generation'

export function beginTerminalFileOpenRequest(): () => boolean {
  const creationAtClick = worktreeCreationOwnershipGeneration()
  const isLatest = beginLinkOpenRequest()
  return () => isLatest() && worktreeCreationOwnershipGeneration() === creationAtClick
}
