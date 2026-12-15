import {
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '@/store/record-transitions/keyed-record-transitions'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { LocalRetirements } from './frame-row-live-bindings'

type RowBindingState = Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>

/** Only main's proven predecessors can leave the local list. A sibling may still own one. */
export function frameRetiredLocalRowBindingsPatch(
  state: RowBindingState,
  retired: LocalRetirements,
  include: (key: string) => boolean = () => true
): Partial<RowBindingState> {
  let tabs: RecordDraft<TerminalTab[]> | undefined
  let lists: RecordDraft<string[]> | undefined
  for (const [key, candidates] of retired) {
    const rows = include(key) ? state.tabsByWorktree[key] : undefined
    if (!rows) {
      continue
    }
    let nextRows: TerminalTab[] | undefined
    let indexByTabId: Map<string, number> | undefined
    for (const [tabId, { rowIndex, ids }] of candidates) {
      const hintedRow = rows[rowIndex]?.id === tabId ? rows[rowIndex] : undefined
      const current = state.ptyIdsByTabId[tabId]
      if (hintedRow && ids.every((id) => hintedRow.ptyId !== id && !current?.includes(id))) {
        continue
      }
      const stillBound = new Set(
        Object.values(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})
      )
      if (ids.every((id) => stillBound.has(id))) {
        continue
      }
      // Optimistic placement can differ from main's terminal order.
      let index = rowIndex
      let row = hintedRow
      if (!row) {
        if (!indexByTabId) {
          indexByTabId = new Map()
          for (const [position, { id }] of rows.entries()) {
            if (!indexByTabId.has(id)) {
              indexByTabId.set(id, position)
            }
          }
        }
        const displacedIndex = indexByTabId.get(tabId)
        if (displacedIndex === undefined) {
          continue
        }
        index = displacedIndex
        row = rows[index]
      }
      if (!row) {
        continue
      }
      const obsolete = (id: string) => ids.includes(id) && !stillBound.has(id)
      const remaining = current?.some(obsolete) ? current.filter((id) => !obsolete(id)) : current
      if (remaining && remaining !== current) {
        lists ??= recordDraft(state.ptyIdsByTabId)
        lists.set(tabId, remaining)
      }
      if (row.ptyId && obsolete(row.ptyId)) {
        nextRows ??= rows.slice()
        nextRows[index] = { ...row, ptyId: remaining?.at(-1) ?? null }
      }
    }
    if (nextRows) {
      tabs ??= tabBucketDraft(state.tabsByWorktree)
      tabs.set(key, nextRows)
    }
  }
  return {
    ...(tabs ? { tabsByWorktree: tabs.finish() } : {}),
    ...(lists ? { ptyIdsByTabId: lists.finish() } : {})
  }
}
