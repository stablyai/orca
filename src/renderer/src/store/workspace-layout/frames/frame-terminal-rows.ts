// Merge a frame's records into the store's, keeping equal objects and the window's own terminal row fields.

import { oracleFlakeLog } from '../../../../../shared/temp-oracle-flake-log'
import {
  sameJson,
  sameJsonExcluding
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  linkOf,
  markFullResync,
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '../../record-transitions/keyed-record-transitions'
import { shownOutside } from './frame-records-shown-outside'
import type { AppState } from '../../types'
import {
  droppedTerminalTabRecordsPatch,
  type DroppedTabRecordsState
} from './frame-dropped-terminal-tab-records'

/** Keep window spawn/recovery and live bindings; main publishes saved bindings until it owns live ones. */
const WINDOW_TERMINAL_TAB_FIELDS = [
  'ptyId',
  'pendingActivationSpawn',
  'recovery',
  'restoredFromSession',
  'agentLaunchPane'
] as const satisfies readonly (keyof TerminalTab)[]

const WINDOW_TERMINAL_TAB_FIELD_SET = new Set<string>(WINDOW_TERMINAL_TAB_FIELDS)

export function mergeTerminalRow(
  existing: TerminalTab | undefined,
  built: TerminalTab,
  newRowFields: (tabId: string) => Partial<TerminalTab> | null
): TerminalTab {
  if (!existing) {
    const fields = newRowFields(built.id)
    return fields ? { ...built, ...fields } : built
  }
  if (sameJsonExcluding(existing, built, WINDOW_TERMINAL_TAB_FIELD_SET)) {
    return existing
  }
  const merged: TerminalTab = { ...built, ptyId: existing.ptyId }
  for (const field of WINDOW_TERMINAL_TAB_FIELDS) {
    if (field === 'ptyId') {
      continue
    }
    if (existing[field] === undefined) {
      delete merged[field]
    } else {
      Object.assign(merged, { [field]: existing[field] })
    }
  }
  return merged
}

/** Each built record, or the store's when equal; the store's array when every record is. */
export function mergeById<T extends { id: string }>(
  existing: T[] | undefined,
  built: readonly T[] | undefined,
  merge: (existing: T | undefined, built: T) => T = (current, next) =>
    current && sameJson(current, next) ? current : next
): T[] | undefined {
  if (!built) {
    return undefined
  }
  const byId = new Map(existing?.map((record) => [record.id, record]))
  const merged = built.map((record) => merge(byId.get(record.id), record))
  return existing &&
    existing.length === merged.length &&
    merged.every((record, index) => record === existing[index])
    ? existing
    : merged
}

const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0)

/** Shows `value` under `key` through `draft`, so the write names exactly the keys it changed. */
export function keyedDraft<T>(draft: RecordDraft<T>) {
  return {
    set(key: string, value: T | undefined): void {
      const current = draft.get(key)
      // A workspace with no records or selection of a kind may be listed empty or left out.
      if (isEmpty(current) && isEmpty(value)) {
        return
      }
      if (
        current === value ||
        (value !== undefined && draft.has(key) && sameJson(current, value))
      ) {
        return
      }
      if (value === undefined) {
        draft.delete(key)
      } else {
        draft.set(key, value)
      }
    },
    finish: (): Record<string, T> => draft.finish()
  }
}

type TerminalPatchState = DroppedTabRecordsState

/** The patch that shows `layouts` as the store's pane trees; empty when they are the store's. */
export function terminalLayoutsPatch(
  state: Pick<AppState, 'terminalLayoutsByTabId'>,
  layouts: AppState['terminalLayoutsByTabId']
): Partial<Pick<AppState, 'terminalLayoutsByTabId'>> {
  if (layouts === state.terminalLayoutsByTabId) {
    return {}
  }
  // A draft-built tree map names its changed tabs; any other is imported whole.
  return {
    terminalLayoutsByTabId: linkOf(layouts) ? layouts : markFullResync(layouts, 'host-mirror-frame')
  }
}

/** The frame's terminal rows and pane trees for `keys`, and the window's per-tab state reconciled against them. */
export function buildLayoutFrameTerminalPatch(
  state: TerminalPatchState,
  built: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>,
  keys: readonly string[],
  /** A tab whose pane layout stays as the store has it: the window's own pane command holds it. */
  keepsTerminalLayout: (tabId: string) => boolean = () => false,
  /** This window's own fields for a row the frame creates. */
  newRowFields: (tabId: string) => Partial<TerminalTab> | null = () => null,
  /** The frame's selection, for a focused tab it closed. */
  activeTabIdByWorktree?: AppState['activeTabIdByWorktree']
): Partial<TerminalPatchState> {
  const rows = keyedDraft(tabBucketDraft(state.tabsByWorktree))
  for (const key of keys) {
    rows.set(
      key,
      mergeById(state.tabsByWorktree[key], built.tabsByWorktree[key], (existing, next) =>
        mergeTerminalRow(existing, next, newRowFields)
      )
    )
  }
  const tabsByWorktree = rows.finish()
  const tabIdsOf = (tabs: Record<string, readonly TerminalTab[]>): Set<string> =>
    new Set(keys.flatMap((key) => (tabs[key] ?? []).map((tab) => tab.id)))
  const layouts = keyedDraft(recordDraft(state.terminalLayoutsByTabId))
  const builtTabIds = tabIdsOf(tabsByWorktree)
  const elsewhere = shownOutside(state.tabsByWorktree, keys)
  for (const tabId of new Set([...tabIdsOf(state.tabsByWorktree), ...builtTabIds])) {
    if (!builtTabIds.has(tabId) && elsewhere(tabId)) {
      continue
    }
    if (
      keepsTerminalLayout(tabId) &&
      tabId in state.terminalLayoutsByTabId &&
      tabId in built.terminalLayoutsByTabId
    ) {
      continue
    }
    // TEMP(oracle-flake)
    if (
      JSON.stringify(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId) !==
      JSON.stringify(built.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId)
    ) {
      oracleFlakeLog({
        k: 'build',
        tab: tabId,
        before: state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId,
        after: built.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId
      })
    }
    layouts.set(tabId, built.terminalLayoutsByTabId[tabId])
  }
  const terminalLayoutsByTabId = layouts.finish()
  const reconciled = droppedTerminalTabRecordsPatch(
    state,
    { tabsByWorktree, terminalLayoutsByTabId, activeTabIdByWorktree },
    keys
  )
  const shownRows = reconciled.tabsByWorktree ?? tabsByWorktree
  return {
    ...reconciled,
    ...(shownRows !== state.tabsByWorktree ? { tabsByWorktree: shownRows } : {}),
    ...terminalLayoutsPatch(state, terminalLayoutsByTabId)
  }
}
