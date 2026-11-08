import { useCallback, useMemo, useState } from 'react'
import { buildAiVaultListRows, type AiVaultGroupSessionLimit } from './ai-vault-group-session-limit'
import type { AiVaultSessionListGroup } from './ai-vault-session-filters'
import type { AiVaultListRow } from './AiVaultVirtualRow'

/** The list's rows with each group capped, plus the "Show more" toggle that lifts one group's cap. */
export function useAiVaultListRows({
  groups,
  collapsedGroups,
  groupSessionLimit
}: {
  groups: readonly AiVaultSessionListGroup[]
  collapsedGroups: ReadonlySet<string>
  groupSessionLimit: AiVaultGroupSessionLimit
}): { vaultRows: AiVaultListRow[]; toggleGroupExpanded: (groupKey: string) => void } {
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [expandedGroupsLimit, setExpandedGroupsLimit] = useState(groupSessionLimit)
  // Why: "Show more" expansions belong to the limit they were made under; a new
  // limit should cap every group again instead of leaving earlier ones fully open.
  if (expandedGroupsLimit !== groupSessionLimit) {
    setExpandedGroupsLimit(groupSessionLimit)
    setExpandedGroups(new Set())
  }

  const vaultRows = useMemo(
    () => buildAiVaultListRows({ groups, collapsedGroups, groupSessionLimit, expandedGroups }),
    [collapsedGroups, expandedGroups, groupSessionLimit, groups]
  )

  const toggleGroupExpanded = useCallback((groupKey: string) => {
    setExpandedGroups((current) => {
      const next = new Set(current)
      if (next.has(groupKey)) {
        next.delete(groupKey)
      } else {
        next.add(groupKey)
      }
      return next
    })
  }, [])

  return { vaultRows, toggleGroupExpanded }
}
