import { useMemo } from 'react'
import { withManagedAccountDisplayNames } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { useAccountsPaneRoster } from './use-accounts-pane-roster'

type Roster = ReturnType<typeof useAccountsPaneRoster>

/** Applies this desktop's saved account names; they change with its settings, e.g. a rename in another window. */
export function useAccountsPaneDisplayNames(
  roster: Pick<Roster, 'ownerCodexAccounts' | 'ownerClaudeAccounts'>,
  localNames: Parameters<typeof withManagedAccountDisplayNames>[1]
): {
  codexAccounts: Roster['ownerCodexAccounts']
  claudeAccounts: Roster['ownerClaudeAccounts']
} {
  const codexAccounts = useMemo(
    () => withManagedAccountDisplayNames(roster.ownerCodexAccounts, localNames, 'codex'),
    [roster.ownerCodexAccounts, localNames]
  )
  const claudeAccounts = useMemo(
    () => withManagedAccountDisplayNames(roster.ownerClaudeAccounts, localNames, 'claude'),
    [roster.ownerClaudeAccounts, localNames]
  )
  return { codexAccounts, claudeAccounts }
}
