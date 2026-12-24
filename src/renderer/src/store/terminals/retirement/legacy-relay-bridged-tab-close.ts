/**
 * A closed tab stops the shells an older Orca's relay still runs for it, as closing any other
 * terminal tab ends its shell. COMPAT(legacy-relay-bridge): revisit 2027-01-15.
 */
import { getPtyExecutionHost } from '../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  collectPtyIdsForTab,
  type TerminalTabRetirementPlan,
  type TerminalTabRetirementState
} from './terminal-tab-retirement'

/** `state` is read before the close prunes the tab, so its own PTYs are still listed. */
export async function stopLegacyRelayBridgedShellsForTab(
  state: TerminalTabRetirementState,
  tabId: string,
  plan: TerminalTabRetirementPlan
): Promise<void> {
  const api = typeof window === 'undefined' ? undefined : window.api?.legacyRelayBridge
  if (!api) {
    return
  }
  // Loaded lazily: the module subscribes to main's pane list on import.
  const { legacyRelayBridgedPanesListed, legacyRelayBridgedPtyIdsForClosingTab } =
    await import('@/components/terminal-pane/pty-transport/legacy-relay/legacy-relay-bridge-panes')
  await legacyRelayBridgedPanesListed()
  // Why: a pane moved to another tab keeps its shell, and main's lease list can lag the move.
  const keep = new Set(plan.sharedPtyIds)
  for (const tabs of Object.values(state.tabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.id !== tabId) {
        collectPtyIdsForTab(state, tab.id, tab.ptyId).forEach((ptyId) => keep.add(ptyId))
      }
    }
  }
  // The bridge can discover a shell by tab ID alone after the caller checked the saved bindings.
  const ptyIds = legacyRelayBridgedPtyIdsForClosingTab(tabId, plan.ptyIds).filter(
    (ptyId) =>
      !keep.has(ptyId) &&
      (!plan.allowedLegacyRelayHost || getPtyExecutionHost(ptyId) === plan.allowedLegacyRelayHost)
  )
  await Promise.allSettled(ptyIds.map((ptyId) => api.close({ ptyId })))
}
