import type { AiVaultScope } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { normalizeAiVaultScopeForContext } from './ai-vault-scope-state'
import { useAiVaultPanelTransientState } from './ai-vault-panel-transient-state'

export function useAiVaultPanelScope({
  activeProjectKey,
  activeWorktreePath,
  local = false,
  initialScope
}: {
  activeProjectKey: string | null
  activeWorktreePath: string | null
  local?: boolean
  initialScope?: AiVaultScope
}) {
  const state = useAiVaultPanelTransientState(local, initialScope)
  return {
    ...state,
    scope: normalizeAiVaultScopeForContext({
      scope: state.preferredScope,
      activeProjectKey,
      activeWorktreePath
    }),
    handleScopeChange: state.selectScope
  }
}
