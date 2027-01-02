import {
  AI_VAULT_AGENTS,
  AI_VAULT_SEARCH_SORTS,
  AI_VAULT_SORTS,
  defaultAiVaultSortDirection,
  isAiVaultAgent,
  type AiVaultAgent,
  type AiVaultSessionKind,
  type AiVaultGroup,
  type AiVaultSearchSort,
  type AiVaultSort,
  type AiVaultSortDirection
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  DEFAULT_AI_VAULT_SESSION_KIND,
  DEFAULT_AI_VAULT_GROUP,
  DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
  DEFAULT_AI_VAULT_SEARCH_SORT,
  DEFAULT_AI_VAULT_SORT
} from './ai-vault-view-defaults'
import {
  DEFAULT_AI_VAULT_SESSION_LIMIT,
  normalizeAiVaultSessionLimit,
  type AiVaultSessionLimit
} from '@/lib/agent-session/history/ai-vault-session-limit'

const MAX_COLLAPSED_GROUPS = 512

export const AI_VAULT_VIEW_OPTIONS_STORAGE_KEY = 'orca.aiVault.viewOptions.v1'

export type AiVaultViewOptions = {
  disabledAgents: AiVaultAgent[]
  sort: AiVaultSort
  sortDirection: AiVaultSortDirection
  searchSort: AiVaultSearchSort
  sessionKind: AiVaultSessionKind
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  collapsedGroups: string[]
}

type AiVaultViewOptionsStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export function createDefaultAiVaultViewOptions(): AiVaultViewOptions {
  return {
    disabledAgents: [],
    sort: DEFAULT_AI_VAULT_SORT,
    sortDirection: defaultAiVaultSortDirection(DEFAULT_AI_VAULT_SORT),
    searchSort: DEFAULT_AI_VAULT_SEARCH_SORT,
    sessionKind: DEFAULT_AI_VAULT_SESSION_KIND,
    group: DEFAULT_AI_VAULT_GROUP,
    hideEmptySessions: DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
    sessionLimit: DEFAULT_AI_VAULT_SESSION_LIMIT,
    collapsedGroups: []
  }
}

export function mergeAiVaultAgentCatalog(extraAgents?: readonly AiVaultAgent[]): AiVaultAgent[] {
  if (!extraAgents?.length) {
    return [...AI_VAULT_AGENTS]
  }
  const seen = new Set<AiVaultAgent>(AI_VAULT_AGENTS)
  const merged: AiVaultAgent[] = [...AI_VAULT_AGENTS]
  for (const agent of extraAgents) {
    if (!seen.has(agent)) {
      seen.add(agent)
      merged.push(agent)
    }
  }
  return merged
}

export function enabledAiVaultAgents(
  disabledAgents: readonly AiVaultAgent[],
  extraAgents?: readonly AiVaultAgent[]
): AiVaultAgent[] {
  const disabled = new Set<AiVaultAgent>(disabledAgents)
  return mergeAiVaultAgentCatalog(extraAgents).filter((agent) => !disabled.has(agent))
}

function isAiVaultSort(value: unknown): value is AiVaultSort {
  return AI_VAULT_SORTS.some((sort) => sort === value)
}

function isAiVaultSortDirection(value: unknown): value is AiVaultSortDirection {
  return value === 'asc' || value === 'desc'
}

function isAiVaultSearchSort(value: unknown): value is AiVaultSearchSort {
  return AI_VAULT_SEARCH_SORTS.some((sort) => sort === value)
}

function isAiVaultGroup(value: unknown): value is AiVaultGroup {
  return value === 'project' || value === 'folder' || value === 'agent'
}

export function normalizeAiVaultViewOptions(value: unknown): AiVaultViewOptions {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  // Empty selection intentionally supports Clear all before enabling one agent.
  const disabledAgents = Array.isArray(record.disabledAgents)
    ? [...new Set(record.disabledAgents)].filter((agent): agent is AiVaultAgent =>
        isAiVaultAgent(agent)
      )
    : []
  const sort = isAiVaultSort(record.sort) ? record.sort : DEFAULT_AI_VAULT_SORT

  return {
    disabledAgents,
    sort,
    // Saves from before directions existed, or whose sort fell back, start in the sort's own direction.
    sortDirection:
      sort === record.sort && isAiVaultSortDirection(record.sortDirection)
        ? record.sortDirection
        : defaultAiVaultSortDirection(sort),
    searchSort: isAiVaultSearchSort(record.searchSort)
      ? record.searchSort
      : DEFAULT_AI_VAULT_SEARCH_SORT,
    sessionKind:
      record.sessionKind === 'main' || record.sessionKind === 'subagents'
        ? record.sessionKind
        : DEFAULT_AI_VAULT_SESSION_KIND,
    group: isAiVaultGroup(record.group) ? record.group : DEFAULT_AI_VAULT_GROUP,
    hideEmptySessions:
      typeof record.hideEmptySessions === 'boolean'
        ? record.hideEmptySessions
        : DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
    sessionLimit: normalizeAiVaultSessionLimit(record.sessionLimit),
    collapsedGroups: Array.isArray(record.collapsedGroups)
      ? [
          ...new Set(
            record.collapsedGroups.filter(
              (key): key is string => typeof key === 'string' && key.length > 0
            )
          )
        ].slice(-MAX_COLLAPSED_GROUPS)
      : []
  }
}

export function toggleAiVaultCollapsedGroup(
  current: ReadonlySet<string>,
  key: string
): ReadonlySet<string> {
  const next = new Set(current)
  if (next.has(key)) {
    next.delete(key)
    return next
  }
  next.add(key)
  const oldest = next.values().next().value
  if (next.size > MAX_COLLAPSED_GROUPS && oldest !== undefined) {
    next.delete(oldest)
  }
  return next
}

function getRendererStorage(): AiVaultViewOptionsStorage | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readAiVaultViewOptions(
  storage: AiVaultViewOptionsStorage | null = getRendererStorage()
): AiVaultViewOptions {
  if (!storage) {
    return createDefaultAiVaultViewOptions()
  }
  try {
    const raw = storage.getItem(AI_VAULT_VIEW_OPTIONS_STORAGE_KEY)
    return raw ? normalizeAiVaultViewOptions(JSON.parse(raw)) : createDefaultAiVaultViewOptions()
  } catch {
    return createDefaultAiVaultViewOptions()
  }
}

export function writeAiVaultViewOptions(
  options: AiVaultViewOptions,
  storage: AiVaultViewOptionsStorage | null = getRendererStorage()
): boolean {
  if (!storage) {
    return false
  }
  try {
    // Persist per client so desktop and mobile preferences cannot overwrite each other.
    storage.setItem(
      AI_VAULT_VIEW_OPTIONS_STORAGE_KEY,
      JSON.stringify(normalizeAiVaultViewOptions(options))
    )
    return true
  } catch {
    return false
  }
}
