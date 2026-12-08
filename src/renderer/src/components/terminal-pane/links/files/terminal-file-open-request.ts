import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { worktreeCreationOwnershipGeneration } from '@/lib/workspace/creation/worktree-creation-ownership-generation'
import { openDetectedFilePath } from './terminal-file-open-routing'
import type { TerminalFileOpenDeps } from './terminal-file-open-deps'

export function beginTerminalFileOpenRequest(
  creationAtClick = worktreeCreationOwnershipGeneration()
): () => boolean {
  const isLatest = beginLinkOpenRequest()
  return () => isLatest() && worktreeCreationOwnershipGeneration() === creationAtClick
}

export function openTerminalFilePath(
  filePath: string,
  line: number | null,
  column: number | null,
  deps: Omit<TerminalFileOpenDeps, 'isCurrentRequest'>
): void {
  openDetectedFilePath(filePath, line, column, {
    ...deps,
    isCurrentRequest: beginTerminalFileOpenRequest()
  })
}
