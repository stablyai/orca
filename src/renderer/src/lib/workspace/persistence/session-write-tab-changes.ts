import type { AppState } from '../../../store/types'
import { isDecorativeAgentTitleFrameChange } from '../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { createWorktreeTabBucketProjection } from '../tabs/worktree-tab-bucket-projection'
import { readRecordChanges } from '../../../store/record-transitions/keyed-record-change-reads'
import type { Keyed } from '../../../store/record-transitions/keyed-record-transitions'
import type { SessionRelevantField } from './workspace-session'
import {
  ACTIVE_FILE_ID_KEYED_FIELD,
  ACTIVE_GROUP_KEYED_FIELD,
  ACTIVE_TAB_TYPE_KEYED_FIELD,
  DIRECT_WORKTREE_KEYED_FIELDS,
  GLOBAL_KEYED_SESSION_FIELDS,
  GROUPS_BY_WORKTREE_KEYED_FIELD,
  LAST_KNOWN_RELAY_PTY_KEYED_FIELD,
  LAYOUT_BY_WORKTREE_KEYED_FIELD,
  PTY_IDS_BY_TAB_KEYED_FIELD,
  SLEEPING_AGENTS_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { TERMINAL_TITLE_SCOPE, UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'

// Title changes only: the rest of a tab feeds other saved fields (layouts, reconnect, groups).
const TERMINAL_TAB_TITLE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'defaultTitle',
  'generatedTitle'
])
const UNIFIED_TAB_LABEL_KEYS: ReadonlySet<string> = new Set(['label', 'generatedLabel'])

type TabBuckets = Readonly<Record<string, readonly { id: string }[]>>

export type TitleChangeScope = Set<string>
export type SessionFieldChangeScope = Set<string> | 'global'

/** Workspaces whose terminal tab list changed beyond titles: the tab presence fields derived from it are rebuilt. */
export class TabStructureChange extends Set<string> {}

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

export function changedTitleBuckets(
  tabs: 'terminal' | 'unified',
  previous: TabBuckets | null,
  next: TabBuckets,
  previousSource: Keyed | null,
  nextSource: Keyed
): TitleChangeScope | 'whole' {
  if (!previous || !previousSource) {
    return 'whole'
  }
  const allowed = tabs === 'terminal' ? TERMINAL_TAB_TITLE_KEYS : UNIFIED_TAB_LABEL_KEYS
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
    if (!before || !after || !onlyKeysChanged(before, after, allowed)) {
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

const IGNORED_TERMINAL_TAB_FIELDS = ORCA_LAYOUT_OWNER_IS_MAIN
  ? (['title', 'pendingActivationSpawn', 'recovery', 'restoredFromSession'] as const)
  : (['title', 'pendingActivationSpawn', 'recovery'] as const)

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

function isKeyedRecord(value: unknown): value is Keyed {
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
  if (changes?.kind !== 'addressed') {
    return 'whole'
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN && changes.keys.size === 0) {
    return 'whole'
  }
  if (!allowDeletes && changes.deleted.size > 0) {
    return 'whole'
  }
  return new Set(changes.keys)
}

export function resolveSessionFieldChangeScope(args: {
  field: SessionRelevantField
  persistKeyed: boolean
  prevFields?: Readonly<Record<string, unknown>> | null
  nextFields?: Readonly<Record<string, unknown>>
  prevTerminalTabs: TabBuckets | null
  terminalTabs: TabBuckets
  prevTabsSource: Keyed | null
  tabsSource: Keyed
  prevUnifiedTabs: TabBuckets | null
  unifiedTabs: TabBuckets
  prevUnifiedTabsSource: Keyed | null
  unifiedTabsSource: Keyed
  /** Raw store records behind projected pty fields; a held projection is not linked to the next source. */
  prevPtySources?: Readonly<Record<string, unknown>> | null
  ptySources?: Readonly<Record<string, unknown>>
}): SessionFieldChangeScope | 'whole' {
  if (!args.persistKeyed) {
    return 'whole'
  }
  if (args.field === TERMINAL_TITLE_SCOPE) {
    const titles = changedTitleBuckets(
      'terminal',
      args.prevTerminalTabs,
      args.terminalTabs,
      args.prevTabsSource,
      args.tabsSource
    )
    if (titles !== 'whole' || !ORCA_LAYOUT_OWNER_IS_MAIN) {
      return titles
    }
    const changed = addressedMapChanges(args.prevTabsSource, args.tabsSource, true)
    return changed === 'whole' ? changed : new TabStructureChange(changed)
  }
  if (args.field === UNIFIED_TITLE_SCOPE) {
    const titles = changedTitleBuckets(
      'unified',
      args.prevUnifiedTabs,
      args.unifiedTabs,
      args.prevUnifiedTabsSource,
      args.unifiedTabsSource
    )
    return titles !== 'whole' || !ORCA_LAYOUT_OWNER_IS_MAIN
      ? titles
      : addressedMapChanges(args.prevUnifiedTabsSource, args.unifiedTabsSource, true)
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return 'whole'
  }
  if (GLOBAL_KEYED_SESSION_FIELDS.has(args.field)) {
    return args.prevFields ? 'global' : 'whole'
  }
  if (
    DIRECT_WORKTREE_KEYED_FIELDS.has(args.field) ||
    args.field === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    args.field === ACTIVE_FILE_ID_KEYED_FIELD ||
    args.field === ACTIVE_GROUP_KEYED_FIELD ||
    args.field === TERMINAL_LAYOUTS_KEYED_FIELD ||
    args.field === GROUPS_BY_WORKTREE_KEYED_FIELD ||
    args.field === LAYOUT_BY_WORKTREE_KEYED_FIELD ||
    args.field === SLEEPING_AGENTS_KEYED_FIELD
  ) {
    return addressedMapChanges(args.prevFields?.[args.field], args.nextFields?.[args.field], true)
  }
  if (
    args.field === PTY_IDS_BY_TAB_KEYED_FIELD ||
    args.field === LAST_KNOWN_RELAY_PTY_KEYED_FIELD
  ) {
    // Keys the projection held back did not change the saved output; tab presence rebuilds re-read them.
    if (args.prevPtySources && args.ptySources) {
      return addressedMapChanges(args.prevPtySources[args.field], args.ptySources[args.field], true)
    }
    return addressedMapChanges(args.prevFields?.[args.field], args.nextFields?.[args.field], true)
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
