import {
  AI_VAULT_AGENTS,
  AI_VAULT_SEARCH_SORTS,
  type AiVaultAgent,
  type AiVaultSessionKind,
  type AiVaultGroup,
  type AiVaultSearchSort,
  type AiVaultSort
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
  searchSort: AiVaultSearchSort
  sessionKind: AiVaultSessionKind
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  collapsedGroups: string[]
  expandedGroups: string[]
}

type AiVaultGroupCollapseState = {
  collapsedGroups: ReadonlySet<string>
  expandedGroups: ReadonlySet<string>
}

export type ToggleAiVaultGroupOptions = {
  defaultCollapsed?: boolean
  listedKeys?: ReadonlySet<string>
}

type AiVaultViewOptionsStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export function createDefaultAiVaultViewOptions(): AiVaultViewOptions {
  return {
    disabledAgents: [],
    sort: DEFAULT_AI_VAULT_SORT,
    searchSort: DEFAULT_AI_VAULT_SEARCH_SORT,
    sessionKind: DEFAULT_AI_VAULT_SESSION_KIND,
    group: DEFAULT_AI_VAULT_GROUP,
    hideEmptySessions: DEFAULT_AI_VAULT_HIDE_EMPTY_SESSIONS,
    sessionLimit: DEFAULT_AI_VAULT_SESSION_LIMIT,
    collapsedGroups: [],
    expandedGroups: []
  }
}

export function enabledAiVaultAgents(disabledAgents: readonly AiVaultAgent[]): AiVaultAgent[] {
  const disabled = new Set<AiVaultAgent>(disabledAgents)
  return AI_VAULT_AGENTS.filter((agent) => !disabled.has(agent))
}

function isAiVaultSort(value: unknown): value is AiVaultSort {
  return value === 'updated' || value === 'created'
}

function isAiVaultSearchSort(value: unknown): value is AiVaultSearchSort {
  return AI_VAULT_SEARCH_SORTS.some((sort) => sort === value)
}

function isAiVaultGroup(value: unknown): value is AiVaultGroup {
  return value === 'project' || value === 'folder' || value === 'agent'
}

function normalizeGroupKeyList(value: unknown, exclude?: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return [
    ...new Set(
      value.filter(
        (key): key is string => typeof key === 'string' && key.length > 0 && !exclude?.has(key)
      )
    )
  ].slice(-MAX_COLLAPSED_GROUPS)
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
  const collapsedGroups = normalizeGroupKeyList(record.collapsedGroups)
  const expandedGroups = normalizeGroupKeyList(record.expandedGroups, new Set(collapsedGroups))

  return {
    disabledAgents,
    sort: isAiVaultSort(record.sort) ? record.sort : DEFAULT_AI_VAULT_SORT,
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
    collapsedGroups,
    expandedGroups
  }
}

function recordAiVaultGroupKey(
  current: ReadonlySet<string>,
  key: string,
  listedKeys?: ReadonlySet<string>
): Set<string> {
  const next = new Set(current)
  // Re-insert so the most recently toggled group stays newest under the LRU cap.
  next.delete(key)
  next.add(key)
  if (next.size > MAX_COLLAPSED_GROUPS) {
    // Prefer evicting overrides for groups not currently listed before falling back to LRU.
    for (const candidate of next) {
      if (next.size <= MAX_COLLAPSED_GROUPS) {
        break
      }
      if (candidate !== key && !listedKeys?.has(candidate)) {
        next.delete(candidate)
      }
    }
    for (const candidate of next) {
      if (next.size <= MAX_COLLAPSED_GROUPS) {
        break
      }
      if (candidate !== key) {
        next.delete(candidate)
      }
    }
  }
  return next
}

function removeAiVaultGroupKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!current.has(key)) {
    return current
  }
  const next = new Set(current)
  next.delete(key)
  return next
}

export function toggleAiVaultGroupCollapse(
  current: AiVaultGroupCollapseState,
  key: string,
  options?: ToggleAiVaultGroupOptions
): AiVaultGroupCollapseState {
  if (key.length === 0) {
    return current
  }
  const defaultCollapsed = options?.defaultCollapsed ?? false
  const currentlyCollapsed = current.collapsedGroups.has(key)
    ? true
    : current.expandedGroups.has(key)
      ? false
      : defaultCollapsed

  if (!currentlyCollapsed) {
    return {
      collapsedGroups: recordAiVaultGroupKey(current.collapsedGroups, key, options?.listedKeys),
      expandedGroups: removeAiVaultGroupKey(current.expandedGroups, key)
    }
  }
  return {
    collapsedGroups: removeAiVaultGroupKey(current.collapsedGroups, key),
    expandedGroups: recordAiVaultGroupKey(current.expandedGroups, key, options?.listedKeys)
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
