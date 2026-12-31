import type { AiVaultScope } from '#shared/ai-vault/contracts/ai-vault-types'

export function shouldShowMobileCurrentWorktreeBadge(scope: AiVaultScope): boolean {
  // Only Project/All mix sibling worktrees; Workspace already means current worktree.
  return scope !== 'workspace'
}
