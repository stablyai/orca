import { clearPaneCacheState } from '#shared/agent-hook-listener/listener-state'
import type { AgentExits } from '../exits/agent-exits'
import type { CommandMarkProofs } from '../exits/command-mark-proofs'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { PromptSentTelemetry } from '../rows/prompt-sent-telemetry'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { LaunchAuthority } from './launch-authority'
import { paneCacheKeyMatchesTab } from './pane-cache-keys'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { PaneMemory } from './pane-memory'
import type { PaneRetirementFences } from './pane-retirement-fences'

/** Clears everything attributable to a closed tab. */
export class TabStatusTeardown {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: PaneKeyAliases
      paneFences: Pick<PaneRetirementFences, 'closeTab' | 'closePane'>
      launchAuthority: Pick<LaunchAuthority, 'restored' | 'revokeRestored'>
      memory: Pick<PaneMemory, 'forget'>
      observedPanes: Pick<RuntimeObservedPanes, 'paneKeys'>
      promptSent: Pick<PromptSentTelemetry, 'trackedPaneKeys'>
      exits: Pick<AgentExits, 'releaseTab'>
      commandMarks: Pick<CommandMarkProofs, 'forgetTab'>
      modelWaits: Pick<TerminalModelWaits, 'dropTab'>
      tmuxStatus: Pick<TmuxPaneStatus, 'clearTab'>
      pendingReads: Pick<PendingHookReads, 'cancel'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
    }
  ) {}

  /** Drop every status/cache claim attributable to a closed tab prefix. */
  drop(tabId: string): void {
    this.parts.modelWaits.dropTab(tabId)
    this.parts.paneFences.closeTab(tabId)
    this.parts.tmuxStatus.clearTab(tabId)
    this.parts.commandMarks.forgetTab(tabId)
    const statusRowsToClear = new Map<string, EnrichedAgentHookEventPayload>()
    for (const [key, row] of this.parts.rows.entries()) {
      if (paneCacheKeyMatchesTab(key, tabId)) {
        statusRowsToClear.set(key, row)
      }
    }
    const paneKeysToClear = new Set(statusRowsToClear.keys())
    for (const paneKey of this.rememberedPaneKeys()) {
      if (paneCacheKeyMatchesTab(paneKey, tabId)) {
        paneKeysToClear.add(paneKey)
      }
    }
    let aliasChanged = false
    for (const [legacyPaneKey, entry] of this.parts.aliases) {
      if (paneCacheKeyMatchesTab(entry.stablePaneKey, tabId)) {
        this.parts.aliases.delete(legacyPaneKey)
        paneKeysToClear.add(legacyPaneKey)
        paneKeysToClear.add(entry.stablePaneKey)
        this.parts.paneFences.closePane(legacyPaneKey)
        this.parts.paneFences.closePane(entry.stablePaneKey)
        aliasChanged = true
      }
    }
    const authorityChanged = this.parts.launchAuthority.revokeRestored(paneKeysToClear)
    let statusChanged = false
    for (const paneKey of paneKeysToClear) {
      if (this.parts.rows.has(paneKey)) {
        statusChanged = true
      }
      this.parts.pendingReads.cancel(paneKey)
      clearPaneCacheState(this.parts.rows.state, paneKey)
      this.parts.memory.forget(paneKey)
    }
    const exitsChanged = this.parts.exits.releaseTab(tabId)
    if (aliasChanged) {
      this.parts.aliases.notifyPersistence()
    }
    for (const row of statusRowsToClear.values()) {
      this.parts.commits.commit(row, undefined)
    }
    if (statusChanged || authorityChanged || exitsChanged) {
      this.parts.persistence.schedule()
    }
    // Subscribers must release pane-scoped state when the tab closes.
    for (const paneKey of statusRowsToClear.keys()) {
      this.parts.subscribers.emitPaneCleared({ paneKey })
    }
  }

  /** Every pane some producer's cache or this runtime's memory still names, with a row or not. */
  private rememberedPaneKeys(): string[] {
    const { state } = this.parts.rows
    const cacheKeys = [
      ...state.lastPromptByPaneKey.keys(),
      ...state.lastToolByPaneKey.keys(),
      ...state.antigravityCompletedTranscriptByPaneKey.keys(),
      ...state.antigravityChildWorkByPaneKey.keys(),
      ...state.ampCompletedCacheKeys
    ]
    return [
      ...cacheKeys.map((key) => key.split('\0', 1)[0] ?? key),
      ...this.parts.observedPanes.paneKeys(),
      ...this.parts.promptSent.trackedPaneKeys(),
      ...this.parts.launchAuthority.restored.map((commitment) => commitment.paneKey)
    ]
  }
}
