import {
  makePaneKey,
  parsePaneKey,
  isTerminalLeafId,
  parseLegacyNumericPaneKey
} from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'

export type PtyPaneKeysHost = {
  getPaneKey(ptyId: string): string | null
  getRestoredAuthority(ptyId: string): { paneKey?: string | null } | undefined
  getLeaves(ptyId: string): readonly RuntimeLeafRecord[]
  getHandles(ptyId: string): string[]
  getSessionRows(handle: string): readonly { paneKey: string }[]
  makeLeafPaneKey(leaf: RuntimeLeafRecord): string
}

/** Every pane key a terminal's agent rows may be filed under. */
export class PtyPaneKeys {
  constructor(private readonly host: PtyPaneKeysHost) {}

  /** Every pane key this PTY could be addressed by, including restored receipts. */
  collect(ptyId: string): Set<string> {
    const paneKeys = new Set<string>()
    const ptyPaneKey = this.host.getPaneKey(ptyId)
    if (ptyPaneKey && parsePaneKey(ptyPaneKey)) {
      paneKeys.add(ptyPaneKey)
    }
    const receipt = this.host.getRestoredAuthority(ptyId)
    if (receipt?.paneKey && parsePaneKey(receipt.paneKey)) {
      paneKeys.add(receipt.paneKey)
    }
    for (const leaf of this.host.getLeaves(ptyId)) {
      if (isValidTerminalTabId(leaf.tabId) && isTerminalLeafId(leaf.leafId)) {
        paneKeys.add(makePaneKey(leaf.tabId, leaf.leafId))
      }
    }
    return paneKeys
  }

  /** collect plus the PTY's raw pane key, which it drops when unparseable. */
  collectWithRaw(ptyId: string): Set<string> {
    const paneKeys = this.collect(ptyId)
    const ptyPaneKey = this.host.getPaneKey(ptyId)
    if (ptyPaneKey) {
      paneKeys.add(ptyPaneKey)
    }
    return paneKeys
  }

  /** Status cleanup also owns runtime-admitted legacy OSC rows; orchestration authority does not. */
  collectForAgentStatus(ptyId: string): Set<string> {
    const paneKeys = this.collect(ptyId)
    const terminalHandles = new Set(this.host.getHandles(ptyId))
    for (const handle of terminalHandles) {
      for (const row of this.host.getSessionRows(handle)) {
        paneKeys.add(row.paneKey)
      }
    }
    const ptyPaneKey = this.host.getPaneKey(ptyId)
    if (ptyPaneKey && parseLegacyNumericPaneKey(ptyPaneKey)) {
      paneKeys.add(ptyPaneKey)
    }
    for (const leaf of this.host.getLeaves(ptyId)) {
      const paneKey = this.host.makeLeafPaneKey(leaf)
      if (parseLegacyNumericPaneKey(paneKey)) {
        paneKeys.add(paneKey)
      }
    }
    return paneKeys
  }
}
