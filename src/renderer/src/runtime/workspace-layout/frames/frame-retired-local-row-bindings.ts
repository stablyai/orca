import {
  recordDraft,
  tabBucketDraft,
  type RecordDraft
} from '@/store/record-transitions/keyed-record-transitions'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { LocalRetirements } from './frame-row-live-bindings'

type RowBindingState = Pick<AppState, 'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>

function removeObsoletePtyIds(
  current: string[] | undefined,
  obsolete: (id: string) => boolean,
  index: number,
  firstId: string | undefined
): string[] | undefined {
  if (!current) {
    return current
  }
  let remaining: string[] | undefined
  if (firstId !== undefined) {
    if (obsolete(firstId)) {
      remaining = current.slice(0, index)
    }
    index++
  }
  for (; index < current.length; index++) {
    const id = current[index]!
    if (obsolete(id)) {
      remaining ??= current.slice(0, index)
    } else {
      remaining?.push(id)
    }
  }
  return remaining ?? current
}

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
      const hint = rows[rowIndex]
      const hintedRow = hint?.id === tabId ? hint : undefined
      const current = state.ptyIdsByTabId[tabId]
      const singleId = ids.length === 1 ? ids[0] : undefined
      // Defer the candidate Set until a row or list can actually change.
      const isCandidate = (id: string) =>
        singleId === undefined ? ids.includes(id) : id === singleId
      let firstIndex = 0
      let firstId: string | undefined
      if (hintedRow) {
        const rowId = hintedRow.ptyId
        const rowCandidate = rowId && isCandidate(rowId)
        if (current) {
          for (; firstIndex < current.length; firstIndex++) {
            const id = current[firstIndex]!
            if (isCandidate(id)) {
              firstId = id
              break
            }
          }
        }
        if (firstId === undefined && !rowCandidate) {
          continue
        }
      }

      const bindings = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId
      const unbound = singleId === undefined ? new Set(ids) : undefined
      let singleBound = false
      for (const leafId in bindings) {
        if (!Object.hasOwn(bindings, leafId)) {
          continue
        }
        const id = bindings[leafId]
        if (id === singleId && singleId !== undefined) {
          singleBound = true
          break
        }
        if (id !== undefined && unbound?.delete(id) && unbound.size === 0) {
          break
        }
      }
      if (singleBound || unbound?.size === 0) {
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
      const obsolete = (id: string) => (unbound ? unbound.has(id) : id === singleId)
      const remaining = removeObsoletePtyIds(current, obsolete, firstIndex, firstId)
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
