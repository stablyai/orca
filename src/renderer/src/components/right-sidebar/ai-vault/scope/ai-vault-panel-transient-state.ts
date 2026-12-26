import { useMemo, useState, useSyncExternalStore } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type {
  AiVaultScope,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { DEFAULT_AI_VAULT_SCOPE } from './ai-vault-scope-state'
import {
  toggleAiVaultGroupCollapse,
  type ToggleAiVaultGroupOptions
} from './ai-vault-view-options-persistence'

export type AiVaultCollapsibleGroup = {
  key: string
  label: string | null
  sessions: readonly Pick<AiVaultSession, 'executionHostId'>[]
}

type AiVaultPanelTransientState = {
  preferredScope: AiVaultScope
  collapsedGroups: ReadonlySet<string>
  expandedGroups: ReadonlySet<string>
}

type AiVaultPanelGroupCollapseState = {
  local: boolean
  collapsedGroups: ReadonlySet<string>
  expandedGroups: ReadonlySet<string>
  toggleGroup: (key: string, options?: ToggleAiVaultGroupOptions) => void
}

export function hasMultipleExecutionHosts(
  groups: readonly Pick<AiVaultCollapsibleGroup, 'label' | 'sessions'>[]
): boolean {
  let firstHostId: string | undefined
  for (const group of groups) {
    if (group.label === null) {
      continue
    }
    for (const session of group.sessions) {
      if (firstHostId === undefined) {
        firstHostId = session.executionHostId
      } else if (session.executionHostId !== firstHostId) {
        return true
      }
    }
  }
  return false
}

function collectListedGroupKeys(
  groups: readonly Pick<AiVaultCollapsibleGroup, 'key' | 'label'>[]
): Set<string> {
  const keys = new Set<string>()
  for (const group of groups) {
    if (group.label !== null) {
      keys.add(group.key)
    }
  }
  return keys
}

function createPanelState() {
  let snapshot: AiVaultPanelTransientState = {
    preferredScope: DEFAULT_AI_VAULT_SCOPE,
    collapsedGroups: new Set(),
    expandedGroups: new Set()
  }
  const listeners = new Set<() => void>()
  const update = (next: AiVaultPanelTransientState): void => {
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    selectScope: (preferredScope: AiVaultScope) => {
      if (snapshot.preferredScope !== preferredScope) {
        update({ ...snapshot, preferredScope })
      }
    },
    toggleGroup: (key: string, options?: ToggleAiVaultGroupOptions) =>
      update({
        ...snapshot,
        ...toggleAiVaultGroupCollapse(snapshot, key, options)
      })
  }
}

// Sidebar navigation unmounts the panel; its scope lasts until this renderer reloads, its folds are saved.
const sidebarState = createPanelState()

export function useAiVaultPanelTransientState(local = false) {
  const [panel] = useState(() => ({
    local,
    state: local ? createPanelState() : sidebarState
  }))
  const snapshot = useSyncExternalStore(panel.state.subscribe, panel.state.getSnapshot)
  return {
    ...snapshot,
    local: panel.local,
    selectScope: panel.state.selectScope,
    toggleGroup: panel.state.toggleGroup
  }
}

export function useAiVaultPanelCollapsedGroups(
  panelState: AiVaultPanelGroupCollapseState,
  groups: readonly AiVaultCollapsibleGroup[]
): {
  collapsedGroups: ReadonlySet<string>
  toggleGroup: (key: string) => void
} {
  const collapseNewByDefault = useMemo(
    () => !panelState.local && hasMultipleExecutionHosts(groups),
    [groups, panelState.local]
  )

  // Untouched groups have no override, so switching into a 2+ host view collapses them for
  // scannability while preserving any group the user explicitly expanded or collapsed.
  const effectiveCollapsedGroups = useMemo(() => {
    if (!collapseNewByDefault) {
      return panelState.collapsedGroups
    }
    const next = new Set(panelState.collapsedGroups)
    for (const group of groups) {
      if (group.label !== null && !panelState.expandedGroups.has(group.key)) {
        next.add(group.key)
      }
    }
    return next
  }, [collapseNewByDefault, groups, panelState.collapsedGroups, panelState.expandedGroups])

  const handleToggleGroup = useLatestHandler((key: string) =>
    panelState.toggleGroup(key, {
      defaultCollapsed: collapseNewByDefault,
      listedKeys: collectListedGroupKeys(groups)
    })
  )

  return {
    collapsedGroups: effectiveCollapsedGroups,
    toggleGroup: handleToggleGroup
  }
}
