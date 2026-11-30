// Read pane copies only in the window-owned branch; main-owned builds use layout alone. Delete these copies with the legacy branch (L80).
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type PtyPane = {
  tabId: string | null
  paneKey: string | null
  /** The graph sequence the pane is good as of; see pty-recorded-surface-topology.ts. */
  recordedAtGraphSequence: number
}

export type PtyPaneSource = Pick<
  RuntimePtyWorktreeRecord,
  'ptyId' | 'tabId' | 'paneKey' | 'surfaceRecordedAtGraphSequence'
>

/** How a helper outside the runtime asks for a terminal's pane: the runtime's `paneOfPty`. */
export type PtyPaneOf = (pty: PtyPaneSource) => PtyPane

/** The pane main's layout binds a terminal to; null when no pane main owns holds it. */
export type MainPaneOfPty = (ptyId: string) => { tabId: string; leafId: string } | null

const NO_PANE: PtyPane = Object.freeze({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 })

/** The tab and pane that hold a terminal; null fields when none does or there is no record. */
export function paneOfPty(
  pty: PtyPaneSource | null | undefined,
  mainPaneOf: MainPaneOfPty
): PtyPane {
  if (!pty) {
    return NO_PANE
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const pane = mainPaneOf(pty.ptyId)
    if (!pane) {
      return NO_PANE
    }
    // Main's binding is current by definition, so no graph statement outranks it.
    return {
      tabId: pane.tabId,
      paneKey:
        isValidTerminalTabId(pane.tabId) && isTerminalLeafId(pane.leafId)
          ? makePaneKey(pane.tabId, pane.leafId)
          : null,
      recordedAtGraphSequence: Number.POSITIVE_INFINITY
    }
  }
  return {
    tabId: pty.tabId ?? null,
    paneKey: pty.paneKey ?? null,
    recordedAtGraphSequence: pty.surfaceRecordedAtGraphSequence ?? 0
  }
}
