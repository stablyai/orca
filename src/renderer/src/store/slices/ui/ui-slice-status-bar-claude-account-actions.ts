import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'

/** Per-account Claude meter toggles; the saved list holds the hidden ids so new accounts show by default. */
export function createStatusBarClaudeAccountActions(
  set: UISliceSet,
  get: UISliceGet
): Partial<UISlice> {
  return {
    hiddenStatusBarClaudeAccountIds: [],
    toggleStatusBarClaudeAccount: (accountId) => {
      const current = get().hiddenStatusBarClaudeAccountIds
      const updated = current.includes(accountId)
        ? current.filter((id) => id !== accountId)
        : [...current, accountId]
      set({ hiddenStatusBarClaudeAccountIds: updated })
      window.api.ui.set({ hiddenStatusBarClaudeAccountIds: updated }).catch(console.error)
    }
  }
}
