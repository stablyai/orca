import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import {
  AI_VAULT_AGENTS,
  defaultAiVaultSortDirection,
  type AiVaultAgent,
  type AiVaultGroup,
  type AiVaultSearchSort,
  type AiVaultSort,
  type AiVaultSortDirection
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  createDefaultAiVaultViewOptions,
  enabledAiVaultAgents,
  readAiVaultViewOptions,
  writeAiVaultViewOptions,
  type AiVaultViewOptions
} from './ai-vault-view-options-persistence'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'

type AiVaultViewOptionsUpdate = (current: AiVaultViewOptions) => AiVaultViewOptions

// Share options between sidebar/resume panels so independent writes cannot undo each other; reread after all unmount.
let mountedOptions: AiVaultViewOptions | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      mountedOptions = null
    }
  }
}

function getOptions(): AiVaultViewOptions {
  mountedOptions ??= readAiVaultViewOptions()
  return mountedOptions
}

function updateOptions(update: AiVaultViewOptionsUpdate): void {
  const current = getOptions()
  const candidate = update(current)
  if (candidate === current) {
    return
  }
  // Setters preserve validity; skip renormalization to retain disabledAgents identity and cached session filtering.
  mountedOptions = candidate
  writeAiVaultViewOptions(candidate)
  for (const listener of listeners) {
    listener()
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
  sortDirection: AiVaultSortDirection
  searchSort: AiVaultSearchSort
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  setSort: (sort: AiVaultSort) => void
  setSortDirection: (sortDirection: AiVaultSortDirection) => void
  setSearchSort: (sort: AiVaultSearchSort) => void
  setGroup: (group: AiVaultGroup) => void
  setHideEmptySessions: (hide: boolean) => void
  setSessionLimit: (limit: AiVaultSessionLimit) => void
  setAgentEnabled: (agent: AiVaultAgent, enabled: boolean) => void
  setAllAgentsEnabled: (enabled: boolean) => void
  resetViewOptions: () => void
} {
  // Build batched menu writes on the updated module copy rather than stale rendered options.
  const options = useSyncExternalStore(subscribe, getOptions)

  // A new sort starts in its own direction, so Oldest first never carries over as Z to A.
  const setSort = useCallback(
    (sort: AiVaultSort) =>
      updateOptions((current) =>
        current.sort === sort
          ? current
          : { ...current, sort, sortDirection: defaultAiVaultSortDirection(sort) }
      ),
    []
  )
  const setSortDirection = useCallback(
    (sortDirection: AiVaultSortDirection) =>
      updateOptions((current) =>
        current.sortDirection === sortDirection ? current : { ...current, sortDirection }
      ),
    []
  )
  const setSearchSort = useCallback(
    (searchSort: AiVaultSearchSort) =>
      updateOptions((current) =>
        current.searchSort === searchSort ? current : { ...current, searchSort }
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
    sortDirection: options.sortDirection,
    searchSort: options.searchSort,
    group: options.group,
    hideEmptySessions: options.hideEmptySessions,
    sessionLimit: options.sessionLimit,
    setSort,
    setSortDirection,
    setSearchSort,
    setGroup,
    setHideEmptySessions,
    setSessionLimit,
    setAgentEnabled,
    setAllAgentsEnabled,
    resetViewOptions
  }
}
