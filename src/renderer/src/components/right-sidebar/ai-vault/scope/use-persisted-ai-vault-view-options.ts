import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type {
  AiVaultAgent,
  AiVaultScope,
  AiVaultSessionKind,
  AiVaultGroup,
  AiVaultSearchSort,
  AiVaultSort
} from '#shared/ai-vault/contracts/ai-vault-types'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import type { ExecutionHostScope } from '#shared/execution-host/execution-host'
import {
  AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
  createDefaultAiVaultViewOptions,
  enabledAiVaultAgents,
  mergeAiVaultAgentCatalog,
  normalizePersistedExecutionHostScope,
  readAiVaultViewOptions,
  writeAiVaultViewOptions,
  toggleAiVaultCollapsedGroup,
  type AiVaultViewOptions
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
    collapsedGroups: keepIfEqual(current.collapsedGroups, stored.collapsedGroups)
  })
}

function onStorage(event: StorageEvent): void {
  if (event.key === AI_VAULT_VIEW_OPTIONS_STORAGE_KEY || event.key === null) {
    refreshOptions()
  }
}

function updateOptions(update: AiVaultViewOptionsUpdate): void {
  const current = mountedOptions ?? readAiVaultViewOptions()
  const candidate = update(current)
  if (candidate === current) {
    return
  }
  // Setters preserve validity; skip renormalization to retain disabledAgents identity and cached session filtering.
  writeAiVaultViewOptions(candidate)
  if (listeners.size > 0) {
    showOptions(candidate)
  }
}

function setPersistedScope(scope: AiVaultScope): void {
  updateOptions((current) => (current.scope === scope ? current : { ...current, scope }))
}

export function usePersistedAiVaultScope() {
  const { scope } = useSyncExternalStore(subscribe, getOptions)
  return { scope, setScope: setPersistedScope }
}

function setPersistedExecutionHostScope(scope: ExecutionHostScope): void {
  const executionHostScope = normalizePersistedExecutionHostScope(scope)
  updateOptions((current) =>
    current.executionHostScope === executionHostScope ? current : { ...current, executionHostScope }
  )
}

export function usePersistedAiVaultExecutionHostScope() {
  const { executionHostScope } = useSyncExternalStore(subscribe, getOptions)
  return { persistedExecutionHostScope: executionHostScope, setPersistedExecutionHostScope }
}

function togglePersistedGroup(key: string): void {
  updateOptions((current) => ({
    ...current,
    collapsedGroups: [...toggleAiVaultCollapsedGroup(new Set(current.collapsedGroups), key)]
  }))
}

export function usePersistedAiVaultGroupCollapse() {
  const { collapsedGroups } = useSyncExternalStore(subscribe, getOptions)
  return {
    collapsedGroups: useMemo(() => new Set(collapsedGroups), [collapsedGroups]),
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

function withAllAgentsEnabled(
  disabledAgents: AiVaultAgent[],
  enabled: boolean,
  availableAgents: readonly AiVaultAgent[]
): AiVaultAgent[] {
  const next = enabled ? [] : [...availableAgents]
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
export function usePersistedAiVaultViewOptions(
  localAgents?: readonly AiVaultAgent[],
  extraAgents?: readonly AiVaultAgent[]
): {
  agents: AiVaultAgent[]
  availableAgents: AiVaultAgent[]
  allAgentsSelected: boolean
  disabledAgents: readonly AiVaultAgent[]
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
  setAllAgentsEnabled: (enabled: boolean, targetAgents?: readonly AiVaultAgent[]) => void
  resetViewOptions: (targetAgents?: readonly AiVaultAgent[]) => void
} {
  // Build batched menu writes on the updated module copy rather than stale rendered options.
  const options = useSyncExternalStore(subscribe, getOptions)
  const availableAgents = useMemo(
    () => mergeAiVaultAgentCatalog([...(extraAgents ?? []), ...(localAgents ?? [])]),
    [extraAgents, localAgents]
  )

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
  const [localEnabledAgents, setLocalEnabledAgents] = useState<AiVaultAgent[] | null>(() =>
    localAgents ? [...new Set(localAgents)] : null
  )
  const local = localEnabledAgents !== null
  const setAgentEnabled = useCallback(
    (agent: AiVaultAgent, enabled: boolean) => {
      if (local) {
        setLocalEnabledAgents((current) => {
          if (!current) {
            return current
          }
          const has = current.includes(agent)
          if (enabled) {
            return has ? current : [...current, agent]
          }
          return has ? current.filter((item) => item !== agent) : current
        })
        return
      }
      updateDisabledAgents((disabled) => withAgentEnabled(disabled, agent, enabled))
    },
    [local]
  )
  const setAllAgentsEnabled = useCallback(
    (enabled: boolean, targetAgents?: readonly AiVaultAgent[]) => {
      const catalog = targetAgents ?? availableAgents
      if (local) {
        setLocalEnabledAgents(enabled ? [...catalog] : [])
        return
      }
      updateDisabledAgents((disabled) => withAllAgentsEnabled(disabled, enabled, catalog))
    },
    [local, availableAgents]
  )
  const resetViewOptions = useCallback(
    (targetAgents?: readonly AiVaultAgent[]) => {
      updateOptions((current) => ({
        ...createDefaultAiVaultViewOptions(),
        collapsedGroups: current.collapsedGroups,
        scope: current.scope,
        executionHostScope: current.executionHostScope,
        // The Session History picker resets only what it shows, so the sidebar keeps its agents and empty-session setting.
        ...(local
          ? { disabledAgents: current.disabledAgents, hideEmptySessions: current.hideEmptySessions }
          : {})
      }))
      if (local) {
        setLocalEnabledAgents([...(targetAgents ?? availableAgents)])
      }
    },
    [local, availableAgents]
  )

  const disabledAgents = useMemo(() => {
    if (!localEnabledAgents) {
      return options.disabledAgents
    }
    const enabledSet = new Set(localEnabledAgents)
    return availableAgents.filter((agent) => !enabledSet.has(agent))
  }, [localEnabledAgents, options.disabledAgents, availableAgents])
  const agents = useMemo(
    () => localEnabledAgents ?? enabledAiVaultAgents(options.disabledAgents, availableAgents),
    [localEnabledAgents, options.disabledAgents, availableAgents]
  )
  const allAgentsSelected = local
    ? availableAgents.every((agent) => agents.includes(agent))
    : options.disabledAgents.length === 0
  return {
    agents,
    availableAgents,
    allAgentsSelected,
    disabledAgents,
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
