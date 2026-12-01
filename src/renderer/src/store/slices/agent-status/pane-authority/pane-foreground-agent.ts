import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import { ensureKeyedStoreSync } from '../../../keyed-subscriptions/keyed-store-sync'
import {
  paneForegroundAgentStoreFor,
  samePaneForegroundAgentEntry,
  samePaneForegroundAgentIdentity
} from '../../../keyed-subscriptions/pane-foreground-agent-store'
import { getTerminalTab } from '../../../terminals/ownership/terminal-tab-owner-index'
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
  /** Pending revalidation retains only Shift+Enter bytes; Ctrl+Enter intentionally uses plain CR fallback that submits either way. */
  routingConfirmationPending?: boolean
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

function paneKeyTabId(paneKey: string): string | null {
  const separator = paneKey.indexOf(':')
  return separator > 0 ? paneKey.slice(0, separator) : null
}

function foregroundChangeNeedsStoreBroadcast(
  state: AppState,
  paneKey: string,
  previous: PaneForegroundAgentEntry | undefined,
  next: PaneForegroundAgentEntry
): boolean {
  if (samePaneForegroundAgentIdentity(previous, next)) {
    return false
  }
  if (previous?.agent != null || next.agent !== null) {
    return true
  }
  if (state.agentStatusByPaneKey?.has(paneKey)) {
    return true
  }
  if (Object.hasOwn(state.sleepingAgentSessionsByPaneKey ?? {}, paneKey)) {
    return true
  }
  const tabId = paneKeyTabId(paneKey)
  if (tabId && getTerminalTab(state.tabsByWorktree, tabId)?.launchAgent) {
    return true
  }
  return false
}

export const createPaneForegroundAgentSlice: StateCreator<
  AppState,
  [],
  [],
  PaneForegroundAgentSlice
> = (set, get, api) => {
  ensureKeyedStoreSync(api)
  const keyed = paneForegroundAgentStoreFor(api)
  return {
    paneForegroundAgentByPaneKey: {},
    setPaneForegroundAgent: (paneKey, entry) => {
      const state = get()
      const current = keyed.read(state.paneForegroundAgentByPaneKey, paneKey)
      if (samePaneForegroundAgentEntry(current, entry)) {
        return
      }
      if (!foregroundChangeNeedsStoreBroadcast(state, paneKey, current, entry)) {
        // Keystroke routing/shell-foreground toggles on plain shells wake only keyed subscribers for this pane/tab.
        keyed.setEntry(paneKey, entry, state.paneForegroundAgentByPaneKey)
        return
      }
      set((s) => {
        const latest = keyed.read(s.paneForegroundAgentByPaneKey, paneKey)
        if (samePaneForegroundAgentEntry(latest, entry)) {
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
      const state = get()
      if (paneKey in state.paneForegroundAgentByPaneKey) {
        set((s) => {
          if (!(paneKey in s.paneForegroundAgentByPaneKey)) {
            return s
          }
          const next = replaceRecordEntries<PaneForegroundAgentEntry>(
            s.paneForegroundAgentByPaneKey,
            [[paneKey, null]]
          )
          return { paneForegroundAgentByPaneKey: next }
        })
      }
      keyed.clearEntries([paneKey], get().paneForegroundAgentByPaneKey)
    },
    clearPaneForegroundAgentByTabPrefix: (tabIdPrefix) => {
      const prefix = `${tabIdPrefix}:`
      const state = get()
      if (Object.keys(state.paneForegroundAgentByPaneKey).some((key) => key.startsWith(prefix))) {
        set(
          (s) =>
            buildPaneForegroundAgentTabPrefixClearPatch(s.paneForegroundAgentByPaneKey, [prefix]) ??
            s
        )
      }
      keyed.clearByTabPrefixes([prefix], get().paneForegroundAgentByPaneKey)
    },
    clearPaneForegroundAgentByWorktree: (worktreeId) => {
      // Entries lack worktree IDs; sweep while tabs still exist, before removeWorktree prunes after terminal teardown.
      const state = get()
      const prefixes = (state.tabsByWorktree[worktreeId] ?? []).map((tab) => `${tab.id}:`)
      if (
        prefixes.length > 0 &&
        Object.keys(state.paneForegroundAgentByPaneKey).some((key) =>
          prefixes.some((prefix) => key.startsWith(prefix))
        )
      ) {
        set((s) => {
          const latestPrefixes = (s.tabsByWorktree[worktreeId] ?? []).map((tab) => `${tab.id}:`)
          return (
            buildPaneForegroundAgentTabPrefixClearPatch(
              s.paneForegroundAgentByPaneKey,
              latestPrefixes
            ) ?? s
          )
        })
      }
      keyed.clearByTabPrefixes(prefixes, get().paneForegroundAgentByPaneKey)
    }
  }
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
