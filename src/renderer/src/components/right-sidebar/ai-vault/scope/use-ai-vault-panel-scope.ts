import { useCallback, useState } from 'react'
import type { AiVaultScope } from '#shared/ai-vault/contracts/ai-vault-types'
import { normalizeAiVaultScopeForContext } from './ai-vault-scope-state'
import { toggleAiVaultCollapsedGroup } from './ai-vault-view-options-persistence'
import {
  usePersistedAiVaultGroupCollapse,
  usePersistedAiVaultScope
} from './use-persisted-ai-vault-view-options'

export function useAiVaultPanelScope({
  activeProjectKey,
  activeWorktreePath,
  local = false
}: {
  activeProjectKey: string | null
  activeWorktreePath: string | null
  local?: boolean
}) {
  const { scope: persistedScope, setScope: setPersistedScope } = usePersistedAiVaultScope()
  const persistedCollapse = usePersistedAiVaultGroupCollapse()
  const [temporaryScope, setTemporaryScope] = useState<AiVaultScope | null>(null)
  const [localCollapsedGroups, setLocalCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const toggleLocalGroup = useCallback(
    (key: string) =>
      setLocalCollapsedGroups((current) => toggleAiVaultCollapsedGroup(current, key)),
    []
  )
  const handleScopeChange = useCallback(
    (nextScope: AiVaultScope) => {
      setTemporaryScope(null)
      setPersistedScope(nextScope)
    },
    [setPersistedScope]
  )
  const preferredScope = temporaryScope ?? persistedScope
  return {
    preferredScope,
    collapsedGroups: local ? localCollapsedGroups : persistedCollapse.collapsedGroups,
    toggleGroup: local ? toggleLocalGroup : persistedCollapse.toggleGroup,
    scope: normalizeAiVaultScopeForContext({
      scope: preferredScope,
      activeProjectKey,
      activeWorktreePath
    }),
    handleScopeChange,
    setTransientScope: setTemporaryScope
  }
}
