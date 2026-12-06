import type { AiVaultScope } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

/** The panel's scopes: Bookmarks lists bookmarked sessions from every project. */
export type AiVaultPanelScope = AiVaultScope | 'bookmarks'

export const DEFAULT_AI_VAULT_SCOPE: AiVaultScope = 'workspace'

export function normalizeAiVaultScopeForContext(args: {
  scope: AiVaultPanelScope
  activeProjectKey: string | null
  activeWorktreePath: string | null
}): AiVaultPanelScope {
  if (args.scope === 'project' && !args.activeProjectKey) {
    return 'all'
  }
  if (args.scope === 'workspace' && !args.activeWorktreePath) {
    return 'all'
  }
  return args.scope
}
