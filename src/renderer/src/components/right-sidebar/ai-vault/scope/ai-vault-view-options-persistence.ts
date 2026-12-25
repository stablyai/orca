import {
  AI_VAULT_AGENTS,
  AI_VAULT_SEARCH_SORTS,
  AI_VAULT_SORTS,
  defaultAiVaultSortDirection,
  type AiVaultAgent,
  type AiVaultGroup,
  type AiVaultSearchSort,
  type AiVaultSort,
  type AiVaultSortDirection
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  DEFAULT_AI_VAULT_GROUP,
  DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
  DEFAULT_AI_VAULT_SEARCH_SORT,
  DEFAULT_AI_VAULT_SORT
} from './ai-vault-view-defaults'
import {
  DEFAULT_AI_VAULT_SESSION_LIMIT,
  normalizeAiVaultSessionLimit,
  type AiVaultSessionLimit
} from '../session-list/ai-vault-session-limit'

export const AI_VAULT_VIEW_OPTIONS_STORAGE_KEY = 'orca.aiVault.viewOptions.v1'

export type AiVaultViewOptions = {
  disabledAgents: AiVaultAgent[]
  sort: AiVaultSort
  sortDirection: AiVaultSortDirection
  searchSort: AiVaultSearchSort
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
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
    group: DEFAULT_AI_VAULT_GROUP,
    hideEmptySessions: DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
    sessionLimit: DEFAULT_AI_VAULT_SESSION_LIMIT
  }
}

export function enabledAiVaultAgents(disabledAgents: readonly AiVaultAgent[]): AiVaultAgent[] {
  const disabled = new Set<AiVaultAgent>(disabledAgents)
  return AI_VAULT_AGENTS.filter((agent) => !disabled.has(agent))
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
  const catalog = new Set<string>(AI_VAULT_AGENTS)
  // Empty selection intentionally supports Clear all before enabling one agent.
  const disabledAgents = Array.isArray(record.disabledAgents)
    ? [...new Set(record.disabledAgents)].filter(
        (agent): agent is AiVaultAgent => typeof agent === 'string' && catalog.has(agent)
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
    group: isAiVaultGroup(record.group) ? record.group : DEFAULT_AI_VAULT_GROUP,
    hideEmptySessions:
      typeof record.hideEmptySessions === 'boolean'
        ? record.hideEmptySessions
        : DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
    sessionLimit: normalizeAiVaultSessionLimit(record.sessionLimit)
  }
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
