import type { StateCreator } from 'zustand'
import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../../types'
import {
  terminalProgressEqual,
  type TerminalProgress
} from '../../../../../../shared/terminal/output/terminal-progress'

/** `order` rises with every report: two panes can report within one clock tick. */
export type TerminalProgressEntry = TerminalProgress & { order: number }

let lastOrder = 0

export type TerminalProgressSlice = {
  /** Live OSC 9;4 progress by pane. Renderer-local; a missing pane reports none. */
  terminalProgressByPaneKey: Record<string, TerminalProgressEntry>
  setTerminalProgress: (paneKey: string, progress: TerminalProgress | null) => void
  clearTerminalProgressByTabIds: (tabIds: readonly string[]) => void
}

export const createTerminalProgressSlice: StateCreator<AppState, [], [], TerminalProgressSlice> = (
  set
) => ({
  terminalProgressByPaneKey: {},
  setTerminalProgress: (paneKey, progress) => {
    set((s) => {
      const current = s.terminalProgressByPaneKey[paneKey] ?? null
      if (terminalProgressEqual(current, progress)) {
        return s
      }
      lastOrder += 1
      return {
        terminalProgressByPaneKey: replaceRecordEntries<TerminalProgressEntry>(
          s.terminalProgressByPaneKey,
          [[paneKey, progress ? { ...progress, order: lastOrder } : null]]
        )
      }
    })
  },
  clearTerminalProgressByTabIds: (tabIds) => {
    set((s) => buildTerminalProgressTabClearPatch(s.terminalProgressByPaneKey, tabIds) ?? s)
  }
})

export function buildTerminalProgressTabClearPatch(
  entries: Record<string, TerminalProgressEntry>,
  tabIds: readonly string[]
): Pick<TerminalProgressSlice, 'terminalProgressByPaneKey'> | null {
  const stale = Object.keys(entries).filter((paneKey) =>
    tabIds.some((tabId) => paneKey.startsWith(`${tabId}:`))
  )
  return stale.length === 0
    ? null
    : {
        terminalProgressByPaneKey: replaceRecordEntries<TerminalProgressEntry>(
          entries,
          stale.map((paneKey) => [paneKey, null] as const)
        )
      }
}

/** A split tab with several reporting panes shows the most recently updated one. */
export function selectTabTerminalProgress(
  entries: Record<string, TerminalProgressEntry>,
  tabId: string
): TerminalProgressEntry | null {
  let latest: TerminalProgressEntry | null = null
  for (const paneKey in entries) {
    const entry = entries[paneKey]
    if (paneKey.startsWith(`${tabId}:`) && (!latest || entry.order > latest.order)) {
      latest = entry
    }
  }
  return latest
}
