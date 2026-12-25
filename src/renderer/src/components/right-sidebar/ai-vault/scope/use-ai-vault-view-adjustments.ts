import type { AiVaultClaudeAccountFilter } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-claude-account'
import {
  setAiVaultClaudeAccountFilter,
  useAiVaultClaudeAccountFilter
} from './ai-vault-claude-account-filter'
import { countAiVaultViewAdjustments } from './ai-vault-view-defaults'

/** The account filter is an adjustment too, so the badge shows it and Reset view clears it. */
export function useAiVaultViewAdjustments(
  options: Parameters<typeof countAiVaultViewAdjustments>[0],
  resetViewOptions: () => void
): {
  claudeAccount: AiVaultClaudeAccountFilter
  viewAdjustmentCount: number
  resetView: () => void
} {
  const claudeAccount = useAiVaultClaudeAccountFilter()
  return {
    claudeAccount,
    viewAdjustmentCount:
      countAiVaultViewAdjustments(options) + (claudeAccount === undefined ? 0 : 1),
    resetView: () => {
      resetViewOptions()
      setAiVaultClaudeAccountFilter(undefined)
    }
  }
}
