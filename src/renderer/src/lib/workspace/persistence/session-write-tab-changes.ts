import type { AppState } from '../../../store/types'
import { isDecorativeAgentTitleFrameChange } from '../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { areInlineFavicons } from '../../../../../shared/browser/browser-favicon-url'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { createWorktreeTabBucketProjection } from '../tabs/worktree-tab-bucket-projection'
import { readRecordChanges } from '../../../store/record-transitions/keyed-record-change-reads'
import type {
  Keyed,
  KeyedSnapshot
} from '../../../store/record-transitions/keyed-record-transitions'
import type { SessionRelevantField } from './workspace-session'
import {
  ACTIVE_FILE_ID_KEYED_FIELD,
  ACTIVE_GROUP_KEYED_FIELD,
  ACTIVE_TAB_TYPE_KEYED_FIELD,
  DIRECT_WORKTREE_KEYED_FIELDS,
  GLOBAL_KEYED_SESSION_FIELDS,
  TAB_GROUPS_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { TERMINAL_TITLE_SCOPE, UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'

// Structural changes can affect other saved fields (layouts, reconnect, groups).
const TERMINAL_TAB_TITLE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'defaultTitle',
  'generatedTitle'
])
const UNIFIED_TAB_METADATA_KEYS: ReadonlySet<string> = new Set([
  'label',
  'generatedLabel',
  'lastFocusedAt'
])
const SEAM_GROUP_SELECTION_FIELDS = ['activeTabId', 'recentTabIds'] as const
const GROUP_SELECTION_KEYS: ReadonlySet<string> = new Set(SEAM_GROUP_SELECTION_FIELDS)

export type SessionFields = Pick<AppState, SessionRelevantField>

/** The session fields of the last state a save was decided on. */
export type SessionWriteBaseline = {
  /** As the store held them; an unchanged identity means nothing to save. */
  stored: SessionFields
  /** With display-only changes, such as spinner titles, held back so they keep their identity. */
  saved: SessionFields
}

export type SessionFieldChangeScope = Set<string> | 'global'

function onlyKeysChanged(
  previous: readonly { id: string }[],
  next: readonly { id: string }[],
  allowed: ReadonlySet<string>
): boolean {
  if (previous.length !== next.length) {
    return false
  }
  return next.every((tab, index) => {
    const before: Record<string, unknown> = previous[index] ?? {}
    const after: Record<string, unknown> = tab
    if (before === after) {
      return true
    }
    if (before.id !== after.id) {
      return false
    }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[key] !== after[key] && !allowed.has(key)) {
        return false
      }
    }
    return true
  })
}

function changedMetadataBuckets(
  allowed: ReadonlySet<string>,
  previous: KeyedSnapshot | null,
  next: KeyedSnapshot,
  previousSource: Keyed | null = previous,
  nextSource: Keyed = next
): Set<string> | 'whole' {
  if (!previous || !previousSource) {
    return 'whole'
  }
  const changes = readRecordChanges(nextSource, previousSource)
  if (changes?.kind !== 'addressed' || changes.added.length > 0 || changes.deleted.size > 0) {
    return 'whole'
  }
  const worktreeIds = new Set<string>()
  for (const worktreeId of changes.keys) {
    const before = previous[worktreeId]
    const after = next[worktreeId]
    if (before === after) {
      continue
    }
    if (
      !Array.isArray(before) ||
      !Array.isArray(after) ||
      !onlyKeysChanged(before, after, allowed)
    ) {
      return 'whole'
    }
    worktreeIds.add(worktreeId)
  }
  return worktreeIds.size > 0 ? worktreeIds : 'whole'
}

type TabsByWorktree = AppState['tabsByWorktree']
type TerminalTab = TabsByWorktree[string][number]
type UnifiedTabsByWorktree = AppState['unifiedTabsByWorktree']
type UnifiedTab = UnifiedTabsByWorktree[string][number]

function changedOutsideTitle(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  ignored: readonly string[]
): boolean {
  return [...Object.keys(previous), ...Object.keys(next)].some(
    (key) => !ignored.includes(key) && previous[key] !== next[key]
  )
}

const IGNORED_TERMINAL_TAB_FIELDS = [
  'title',
  'pendingActivationSpawn',
  'recovery',
  'restoredFromSession'
] as const

export function createTerminalSessionTabsProjection() {
  return createWorktreeTabBucketProjection<TerminalTab, TerminalTab>({
    projectTab: (tab) => tab,
    isSameProjectedTab: (prev, next) =>
      prev === next ||
      (!changedOutsideTitle(prev, next, IGNORED_TERMINAL_TAB_FIELDS) &&
        (prev.title === next.title || isDecorativeAgentTitleFrameChange(prev.title, next.title)))
  })
}

export function mergePendingSessionFieldScope(
  pending: Map<SessionRelevantField, SessionFieldChangeScope | 'whole'>,
  field: SessionRelevantField,
  scope: SessionFieldChangeScope | 'whole'
): void {
  const existing = pending.get(field)
  if (scope === 'whole' || existing === 'whole') {
    pending.set(field, 'whole')
  } else if (scope === 'global' || existing === 'global') {
    pending.set(
      field,
      scope === 'global' && (!existing || existing === 'global') ? 'global' : 'whole'
    )
  } else if (existing) {
    scope.forEach((worktreeId) => existing.add(worktreeId))
  } else {
    pending.set(field, scope)
  }
}

function isKeyedRecord(value: unknown): value is KeyedSnapshot {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function addressedMapChanges(
  previous: unknown,
  next: unknown,
  allowDeletes: boolean
): Set<string> | 'whole' {
  if (!isKeyedRecord(previous) || !isKeyedRecord(next)) {
    return 'whole'
  }
  const changes = readRecordChanges(next, previous)
  if (changes?.kind !== 'addressed' || changes.keys.size === 0) {
    return 'whole'
  }
  if (!allowDeletes && changes.deleted.size > 0) {
    return 'whole'
  }
  return new Set(changes.keys)
}

export function resolveSessionFieldChangeScope({
  field,
  persistKeyed,
  previous,
  next
}: {
  field: SessionRelevantField
  persistKeyed: boolean
  previous: SessionWriteBaseline | null
  next: SessionWriteBaseline
}): SessionFieldChangeScope | 'whole' {
  if (!persistKeyed) {
    return 'whole'
  }
  if (field === TERMINAL_TITLE_SCOPE) {
    return changedMetadataBuckets(
      TERMINAL_TAB_TITLE_KEYS,
      previous?.saved[field] ?? null,
      next.saved[field],
      previous?.stored[field],
      next.stored[field]
    )
  }
  if (field === UNIFIED_TITLE_SCOPE) {
    return changedMetadataBuckets(
      UNIFIED_TAB_METADATA_KEYS,
      previous?.saved[field] ?? null,
      next.saved[field],
      previous?.stored[field],
      next.stored[field]
    )
  }
  if (field === TAB_GROUPS_KEYED_FIELD) {
    const before = previous?.saved[field]
    const after = next.saved[field]
    return isKeyedRecord(before) && isKeyedRecord(after)
      ? changedMetadataBuckets(GROUP_SELECTION_KEYS, before, after)
      : 'whole'
  }
  if (GLOBAL_KEYED_SESSION_FIELDS.has(field)) {
    return previous ? 'global' : 'whole'
  }
  if (
    DIRECT_WORKTREE_KEYED_FIELDS.has(field) ||
    field === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    field === ACTIVE_FILE_ID_KEYED_FIELD
  ) {
    return addressedMapChanges(previous?.saved[field], next.saved[field], true)
  }
  if (field === ACTIVE_GROUP_KEYED_FIELD || field === TERMINAL_LAYOUTS_KEYED_FIELD) {
    return addressedMapChanges(previous?.saved[field], next.saved[field], false)
  }
  return 'whole'
}

export function createUnifiedSessionTabsProjection() {
  return createWorktreeTabBucketProjection<UnifiedTab, UnifiedTab>({
    projectTab: (tab) => tab,
    isSameProjectedTab: (prev, next) =>
      prev === next ||
      (!changedOutsideTitle(prev, next, ['label']) &&
        (prev.label === next.label ||
          (prev.contentType === 'terminal' &&
            next.contentType === 'terminal' &&
            isDecorativeAgentTitleFrameChange(prev.label, next.label))))
  })
}

function differsOnlyByInlineFavicon<T extends { faviconUrl?: string | null }>(
  prev: T,
  next: T
): boolean {
  return (
    prev === next ||
    (areInlineFavicons(prev.faviconUrl, next.faviconUrl) &&
      !changedOutsideTitle(prev, next, ['faviconUrl']))
  )
}

export function createBrowserSessionTabsProjection<
  BrowserTab extends BrowserPage | BrowserWorkspace
>() {
  return createWorktreeTabBucketProjection<BrowserTab, BrowserTab>({
    projectTab: (tab) => tab,
    isSameProjectedTab: differsOnlyByInlineFavicon
  })
}

export function createBrowserSessionHistoryProjection() {
  let source: AppState['browserUrlHistory'] | null = null
  let projected: AppState['browserUrlHistory'] = []
  return (next: AppState['browserUrlHistory']): AppState['browserUrlHistory'] => {
    if (source !== next) {
      source = next
      const previous = projected
      if (
        previous.length !== next.length ||
        next.some((entry, index) => !differsOnlyByInlineFavicon(previous[index], entry))
      ) {
        projected = next
      }
    }
    return projected
  }
}
