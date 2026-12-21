import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'

/** 'launch-record': the daemon's launch identity on reattach, which can outlive the process. */
export type PaneForegroundAgentEvidence = 'process-read' | 'launch-record'

export type PaneForegroundAgentEntry = {
  /** Recognized agent process in the pane's foreground; null when unknown. */
  agent: TerminalAgent | null
  /** Where `agent` came from. Only 'process-read' is a live read; absent counts as unconfirmed,
   *  so a writer that omits it cannot make a sidebar row look process-backed. */
  agentEvidence?: PaneForegroundAgentEvidence
  /** True only when fresh provider evidence is safe for input-byte routing. */
  routingTrusted?: boolean
  /** True after exit/input evidence revokes routing until provider confirmation. */
  routingRevoked?: boolean
  /** Pending revalidation retains previously trusted CSI-u routing (Shift+Enter and Ctrl+Enter) while process confirmation is in flight. */
  routingConfirmationPending?: boolean
  /** True when an accepted live hook from an incompatible agent superseded this entry's tab icon without revoking keyboard routing authority. */
  displaySuperseded?: true
  /** True once the foreground is proven back at the shell (OSC 133;D) —
   *  process-grade launched-agent exit evidence, independent of titles. */
  shellForeground: boolean
}

/** Local process-table evidence at OSC 133 boundaries supports agents without hooks/titles, below hook rows in icon priority. */
export type PaneForegroundAgentSlice = {
  paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry>
  setPaneForegroundAgent: (paneKey: string, entry: PaneForegroundAgentEntry) => void
  clearPaneForegroundAgent: (paneKey: string) => void
  /** Wholesale teardown sweeps (tab close, worktree sleep/remove) retire pane
   *  keys without per-pane close events — clear their entries too. */
  clearPaneForegroundAgentByTabPrefix: (tabIdPrefix: string) => void
  clearPaneForegroundAgentByWorktree: (worktreeId: string) => void
}

export const createPaneForegroundAgentSlice: StateCreator<
  AppState,
  [],
  [],
  PaneForegroundAgentSlice
> = (set) => ({
  paneForegroundAgentByPaneKey: {},
  setPaneForegroundAgent: (paneKey, entry) => {
    set((s) => {
      const current = s.paneForegroundAgentByPaneKey[paneKey]
      if (
        current &&
        current.agent === entry.agent &&
        current.agentEvidence === entry.agentEvidence &&
        current.routingTrusted === entry.routingTrusted &&
        current.routingRevoked === entry.routingRevoked &&
        current.routingConfirmationPending === entry.routingConfirmationPending &&
        current.displaySuperseded === entry.displaySuperseded &&
        current.shellForeground === entry.shellForeground
      ) {
        return s
      }
      return {
        paneForegroundAgentByPaneKey: replaceRecordEntries<PaneForegroundAgentEntry>(
          s.paneForegroundAgentByPaneKey,
          [[paneKey, entry]]
        )
      }
    })
  },
  clearPaneForegroundAgent: (paneKey) => {
    set((s) => {
      if (!(paneKey in s.paneForegroundAgentByPaneKey)) {
        return s
      }
      const next = replaceRecordEntries<PaneForegroundAgentEntry>(s.paneForegroundAgentByPaneKey, [
        [paneKey, null]
      ])
      return { paneForegroundAgentByPaneKey: next }
    })
  },
  clearPaneForegroundAgentByTabPrefix: (tabIdPrefix) => {
    set(
      (s) =>
        buildPaneForegroundAgentTabPrefixClearPatch(s.paneForegroundAgentByPaneKey, [
          `${tabIdPrefix}:`
        ]) ?? s
    )
  },
  clearPaneForegroundAgentByWorktree: (worktreeId) => {
    // Entries lack worktree IDs; sweep while tabs still exist, before removeWorktree prunes after terminal teardown.
    set((s) => {
      const prefixes = (s.tabsByWorktree[worktreeId] ?? []).map((tab) => `${tab.id}:`)
      return (
        buildPaneForegroundAgentTabPrefixClearPatch(s.paneForegroundAgentByPaneKey, prefixes) ?? s
      )
    })
  }
})

/** Live process-read foreground identity; retains Windows ConPTY pending reconfirmation, drops revoked/launch-record entries. */
export function confirmedForegroundProcessAgent(
  entry: PaneForegroundAgentEntry | undefined
): TerminalAgent | null {
  if (
    !entry?.agent ||
    entry.shellForeground ||
    entry.displaySuperseded === true ||
    entry.agentEvidence !== 'process-read' ||
    (entry.routingRevoked === true && entry.routingConfirmationPending !== true)
  ) {
    return null
  }
  return entry.agent
}

/** Daemon reattach launch metadata; weaker fallback below titles, completed hooks, sleeping records, and launchAgent. */
export function reattachLaunchRecordAgent(
  entry: PaneForegroundAgentEntry | undefined
): TerminalAgent | null {
  if (
    !entry?.agent ||
    entry.shellForeground ||
    entry.displaySuperseded === true ||
    entry.agentEvidence !== 'launch-record' ||
    entry.routingRevoked === true
  ) {
    return null
  }
  return entry.agent
}

export function buildPaneForegroundAgentTabPrefixClearPatch(
  entries: Record<string, PaneForegroundAgentEntry>,
  tabPrefixes: readonly string[]
): Pick<PaneForegroundAgentSlice, 'paneForegroundAgentByPaneKey'> | null {
  if (tabPrefixes.length === 0) {
    return null
  }
  const staleKeys = Object.keys(entries).filter((paneKey) =>
    tabPrefixes.some((prefix) => paneKey.startsWith(prefix))
  )
  if (staleKeys.length === 0) {
    return null
  }
  const next = replaceRecordEntries<PaneForegroundAgentEntry>(
    entries,
    staleKeys.map((key) => [key, null] as const)
  )
  return { paneForegroundAgentByPaneKey: next }
}
