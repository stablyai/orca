import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../../types'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import { isSuspendedAgentExitCode } from '#shared/native-chat/agent-presence/native-chat-agent-presence'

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
  /** True once the foreground is proven back at the shell (OSC 133;D) —
   *  process-grade launched-agent exit evidence, independent of titles. */
  shellForeground: boolean
  /** The shell's 133;D code for the command that handed the foreground back, when it gave one. */
  exitCode?: number
  /** Which of the pane's 133;D reports this shell return follows; tells a repeat return from a stale one. */
  shellReturn?: number
  /** Set by the store: a job was suspended (Ctrl+Z) and no agent has come back to the foreground since. A later
   *  command's own exit code must not read as the suspended agent's exit. */
  suspendedAgent?: true
  /** Set by the store: the agent just handed the foreground back and the shell has not said why yet. */
  agentReturnPending?: true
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
      const agentJustLeft =
        (current?.agent != null && !current.shellForeground) || current?.agentReturnPending === true
      // A shell row without its code yet, or an inconclusive one (a command started before the read settled), can
      // arrive between the agent and the 133;D that says why it left.
      const agentReturnPending = entry.agent == null && entry.exitCode == null && agentJustLeft
      // Armed only when the stopped job was the agent; only `fg` (an agent in the foreground again) ends it,
      // and the pane's PTY exit clears the whole entry.
      const suspendedAgent =
        entry.agent == null &&
        ((entry.shellForeground && isSuspendedAgentExitCode(entry.exitCode) && agentJustLeft) ||
          current?.suspendedAgent === true)
      const { suspendedAgent: _suspended, agentReturnPending: _pending, ...reported } = entry
      const next: PaneForegroundAgentEntry = {
        ...reported,
        ...(suspendedAgent ? { suspendedAgent: true as const } : {}),
        ...(agentReturnPending ? { agentReturnPending: true as const } : {})
      }
      if (
        current &&
        current.agent === entry.agent &&
        current.agentEvidence === entry.agentEvidence &&
        current.routingTrusted === entry.routingTrusted &&
        current.routingRevoked === entry.routingRevoked &&
        current.routingConfirmationPending === entry.routingConfirmationPending &&
        current.shellForeground === entry.shellForeground &&
        current.exitCode === entry.exitCode &&
        current.shellReturn === entry.shellReturn &&
        current.suspendedAgent === next.suspendedAgent &&
        current.agentReturnPending === next.agentReturnPending
      ) {
        return s
      }
      return {
        paneForegroundAgentByPaneKey: replaceRecordEntries<PaneForegroundAgentEntry>(
          s.paneForegroundAgentByPaneKey,
          [[paneKey, next]]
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

/** Foreground identity for tab precedence; launch records are excluded because they can outlive their process. */
export function foregroundProcessAgent(
  entry: PaneForegroundAgentEntry | undefined
): TerminalAgent | null {
  return entry?.agentEvidence === 'launch-record' ? null : (entry?.agent ?? null)
}

/** Daemon reattach launch identity; tab precedence ranks it below completed hooks and launch intent. */
export function reattachLaunchRecordAgent(
  entry: PaneForegroundAgentEntry | undefined
): TerminalAgent | null {
  return entry?.agentEvidence === 'launch-record' ? entry.agent : null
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
