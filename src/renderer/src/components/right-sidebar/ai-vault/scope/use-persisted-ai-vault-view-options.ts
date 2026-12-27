import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import {
  AI_VAULT_AGENTS,
  type AiVaultAgent,
  type AiVaultSessionKind,
  type AiVaultGroup,
  type AiVaultSearchSort,
  type AiVaultSort
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import {
  AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
  createDefaultAiVaultViewOptions,
  enabledAiVaultAgents,
  readAiVaultViewOptions,
  writeAiVaultViewOptions,
  toggleAiVaultGroupCollapse,
  type AiVaultViewOptions,
  type ToggleAiVaultGroupOptions
} from './ai-vault-view-options-persistence'
import type { AiVaultSessionLimit } from '@/lib/agent-session/history/ai-vault-session-limit'

type AiVaultViewOptionsUpdate = (current: AiVaultViewOptions) => AiVaultViewOptions

// Share options between sidebar/resume panels so independent writes cannot undo each other; reread after all unmount.
let mountedOptions: AiVaultViewOptions | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('storage', onStorage)
    // Another window may have saved between the first render's read and this subscription.
    refreshOptions()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.removeEventListener('storage', onStorage)
      mountedOptions = null
    }
  }
}

function getOptions(): AiVaultViewOptions {
  mountedOptions ??= readAiVaultViewOptions()
  return mountedOptions
}

function showOptions(next: AiVaultViewOptions): void {
  mountedOptions = next
  for (const listener of listeners) {
    listener()
  }
}

function keepIfEqual<T>(current: T, stored: T): T {
  return persistedUIValuesEqual(current, stored) ? current : stored
}

function refreshOptions(): void {
  const current = getOptions()
  const stored = readAiVaultViewOptions()
  if (persistedUIValuesEqual(current, stored)) {
    return
  }
  // Unchanged arrays keep their identity so another window's save does not refilter sessions or rebuild rows.
  showOptions({
    ...stored,
    disabledAgents: keepIfEqual(current.disabledAgents, stored.disabledAgents),
    collapsedGroups: keepIfEqual(current.collapsedGroups, stored.collapsedGroups),
    expandedGroups: keepIfEqual(current.expandedGroups, stored.expandedGroups)
  })
}

function onStorage(event: StorageEvent): void {
  if (event.key === AI_VAULT_VIEW_OPTIONS_STORAGE_KEY || event.key === null) {
    refreshOptions()
  }
}

function updateOptions(update: AiVaultViewOptionsUpdate): void {
  const current = getOptions()
  const candidate = update(current)
  if (candidate === current) {
    return
  }
  // Setters preserve validity; skip renormalization to retain disabledAgents identity and cached session filtering.
  writeAiVaultViewOptions(candidate)
  showOptions(candidate)
}

function togglePersistedGroup(key: string, options?: ToggleAiVaultGroupOptions): void {
  updateOptions((current) => {
    const currentCollapsed = new Set(current.collapsedGroups)
    const currentExpanded = new Set(current.expandedGroups)
    const next = toggleAiVaultGroupCollapse(
      { collapsedGroups: currentCollapsed, expandedGroups: currentExpanded },
      key,
      options
    )
    if (next.collapsedGroups === currentCollapsed && next.expandedGroups === currentExpanded) {
      return current
    }
    return {
      ...current,
      collapsedGroups:
        next.collapsedGroups === currentCollapsed
          ? current.collapsedGroups
          : [...next.collapsedGroups],
      expandedGroups:
        next.expandedGroups === currentExpanded ? current.expandedGroups : [...next.expandedGroups]
    }
  })
}

export function usePersistedAiVaultGroupCollapse() {
  const { collapsedGroups, expandedGroups } = useSyncExternalStore(subscribe, getOptions)
  return {
    collapsedGroups: useMemo(() => new Set(collapsedGroups), [collapsedGroups]),
    expandedGroups: useMemo(() => new Set(expandedGroups), [expandedGroups]),
    toggleGroup: togglePersistedGroup
  }
}

function withAgentEnabled(
  disabledAgents: AiVaultAgent[],
  agent: AiVaultAgent,
  enabled: boolean
): AiVaultAgent[] {
  if (enabled === !disabledAgents.includes(agent)) {
    return disabledAgents
  }
  // Allow zero agents so Clear then selecting one remains possible.
  return enabled ? disabledAgents.filter((entry) => entry !== agent) : [...disabledAgents, agent]
}

function withAllAgentsEnabled(disabledAgents: AiVaultAgent[], enabled: boolean): AiVaultAgent[] {
  const next = enabled ? [] : [...AI_VAULT_AGENTS]
  const unchanged =
    next.length === disabledAgents.length && next.every((agent) => disabledAgents.includes(agent))
  return unchanged ? disabledAgents : next
}

function updateDisabledAgents(update: (disabledAgents: AiVaultAgent[]) => AiVaultAgent[]): void {
  updateOptions((current) => {
    const disabledAgents = update(current.disabledAgents)
    return disabledAgents === current.disabledAgents ? current : { ...current, disabledAgents }
  })
}

/** `localAgents` gives the panel its own agent filter, starting with those agents; it is never saved. */
export function usePersistedAiVaultViewOptions(localAgents?: readonly AiVaultAgent[]): {
  agents: AiVaultAgent[]
  sort: AiVaultSort
  searchSort: AiVaultSearchSort
  sessionKind: AiVaultSessionKind
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  setSort: (sort: AiVaultSort) => void
  setSearchSort: (sort: AiVaultSearchSort) => void
  setSessionKind: (kind: AiVaultSessionKind) => void
  setGroup: (group: AiVaultGroup) => void
  setHideEmptySessions: (hide: boolean) => void
  setSessionLimit: (limit: AiVaultSessionLimit) => void
  setAgentEnabled: (agent: AiVaultAgent, enabled: boolean) => void
  setAllAgentsEnabled: (enabled: boolean) => void
  resetViewOptions: () => void
} {
  // Build batched menu writes on the updated module copy rather than stale rendered options.
  const options = useSyncExternalStore(subscribe, getOptions)

  const setSort = useCallback(
    (sort: AiVaultSort) =>
      updateOptions((current) => (current.sort === sort ? current : { ...current, sort })),
    []
  )
  const setSearchSort = useCallback(
    (searchSort: AiVaultSearchSort) =>
      updateOptions((current) =>
        current.searchSort === searchSort ? current : { ...current, searchSort }
      ),
    []
  )
  const setSessionKind = useCallback(
    (sessionKind: AiVaultSessionKind) =>
      updateOptions((current) =>
        current.sessionKind === sessionKind ? current : { ...current, sessionKind }
      ),
    []
  )
  const setGroup = useCallback(
    (group: AiVaultGroup) =>
      updateOptions((current) => (current.group === group ? current : { ...current, group })),
    []
  )
  const setHideEmptySessions = useCallback(
    (hideEmptySessions: boolean) =>
      updateOptions((current) =>
        current.hideEmptySessions === hideEmptySessions
          ? current
          : { ...current, hideEmptySessions }
      ),
    []
  )
  const setSessionLimit = useCallback(
    (sessionLimit: AiVaultSessionLimit) =>
      updateOptions((current) =>
        current.sessionLimit === sessionLimit ? current : { ...current, sessionLimit }
      ),
    []
  )
  const [localDisabledAgents, setLocalDisabledAgents] = useState(() =>
    localAgents ? AI_VAULT_AGENTS.filter((agent) => !localAgents.includes(agent)) : null
  )
  const local = localDisabledAgents !== null
  const updateAgents = useCallback(
    (update: (disabledAgents: AiVaultAgent[]) => AiVaultAgent[]) =>
      local
        ? setLocalDisabledAgents((current) => current && update(current))
        : updateDisabledAgents(update),
    [local]
  )
  const setAgentEnabled = useCallback(
    (agent: AiVaultAgent, enabled: boolean) =>
      updateAgents((disabled) => withAgentEnabled(disabled, agent, enabled)),
    [updateAgents]
  )
  const setAllAgentsEnabled = useCallback(
    (enabled: boolean) => updateAgents((disabled) => withAllAgentsEnabled(disabled, enabled)),
    [updateAgents]
  )
  const resetViewOptions = useCallback(() => {
    updateOptions((current) => ({
      ...createDefaultAiVaultViewOptions(),
      collapsedGroups: current.collapsedGroups,
      expandedGroups: current.expandedGroups,
      // The Session History picker resets only what it shows, so the sidebar keeps its agents and empty-session setting.
      ...(local
        ? { disabledAgents: current.disabledAgents, hideEmptySessions: current.hideEmptySessions }
        : {})
    }))
    if (local) {
      setLocalDisabledAgents([])
    }
  }, [local])

  const disabledAgents = localDisabledAgents ?? options.disabledAgents
  const agents = useMemo(() => enabledAiVaultAgents(disabledAgents), [disabledAgents])
  return {
    agents,
    sort: options.sort,
    searchSort: options.searchSort,
    sessionKind: options.sessionKind,
    group: options.group,
    hideEmptySessions: options.hideEmptySessions,
    sessionLimit: options.sessionLimit,
    setSort,
    setSearchSort,
    setSessionKind,
    setGroup,
    setHideEmptySessions,
    setSessionLimit,
    setAgentEnabled,
    setAllAgentsEnabled,
    resetViewOptions
  }
}
